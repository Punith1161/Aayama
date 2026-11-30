# ADR-0003: Transactional outbox with an in-process polling dispatcher

- **Status:** Accepted (implemented on `main`)
- **Date:** 2026-11-30
- Shaped by skill: engineering:architecture (reliability patterns from engineering:system-design)

## Context

Modules react to each other through domain events (§9.2): the timeline projects every event; future
automations evaluate rules; dashboards invalidate widgets. A write must never succeed while its event is
lost, and a consumer failure must not roll back the producer.

## Decision

**Write side.** `aayama_api.sdk.publish(conn, type, payload, workspace_id=, actor_id=, version=, trace_id=)`
(or `ctx.publish(...)`) inserts a row into `core.outbox` on the request's connection, i.e. inside the same
transaction as the business change. Envelope columns: `id` (UUIDv7), `type`, `version`, `occurred_at`,
`workspace_id`, `actor_id`, `payload jsonb`, `trace_id` (the request id). Delivery bookkeeping:
`published_at`, `attempts`, `last_error`, `dead_lettered_at`.

**Wake-up.** An `AFTER INSERT` trigger (`core.notify_outbox`) calls `pg_notify('aayama_outbox', id)`.
The current dispatcher does **not** `LISTEN`; it polls every `OUTBOX_POLL_INTERVAL_SECONDS` (default
1.0 s) and only sleeps when a batch was empty. The NOTIFY is in place for a future low-latency listener.

**Dispatch** (`core/events.py::Dispatcher.process_batch`):

1. In one transaction, select up to 100 rows `where published_at is null and dead_lettered_at is null and
   (attempts = 0 or occurred_at + 2^attempts seconds < now()) order by occurred_at for update skip locked`.
2. For each row, find subscriptions on the `EventBus` matching `type` + `version` exactly, or `*`.
3. Deliver each subscription in **its own transaction**: first
   `insert into core.processed_events (consumer, event_id) on conflict do nothing`; if nothing was
   inserted the event was already processed by that consumer → skip. Then, if the consumer's module is
   disabled in the event's workspace, stop (the processed row commits, so the event is consumed without
   effect). Otherwise run the handler. A handler exception rolls back its transaction, including the
   processed row.
4. If every subscription succeeded → `published_at = now()`. Otherwise `attempts += 1`, `last_error` is
   stored, and when `attempts + 1 >= OUTBOX_MAX_ATTEMPTS` (default 8) → `dead_lettered_at = now()`.

**Semantics.** At-least-once delivery with per-consumer idempotency. Consumer ids are
`<module>:<event key>` (e.g. `timeline:*`). Successful consumers are not re-run when a sibling consumer
fails and the event is retried. Handlers should still be idempotent on their own (timeline uses a unique
`event_id` column with `on conflict do nothing`). Ordering is by `occurred_at` per batch, best effort only.

**Backoff.** Exponential, base 2 seconds, measured from `occurred_at` (not from the last attempt), no
jitter. Attempt *n+1* becomes eligible `2^n` seconds after `occurred_at`, so with the default 8 attempts
a permanently failing event is dead-lettered a little over two minutes (2^7 = 128 s) after it occurred.

**Dead letters and replay.** `python -m aayama_api.cli replay-dead-letters` resets `dead_lettered_at` and
`attempts` for every dead-lettered row (the function `replay_dead_letters(conn, event_ids)` also accepts
specific ids). `python -m aayama_api.cli drain-outbox` delivers everything pending once.
`/readyz` reports `outbox_lag_seconds` (age of the oldest undelivered, non-dead-lettered row).

**Where it runs.** The dispatcher is an asyncio task started in the FastAPI lifespan of every API process
(`RUN_OUTBOX_DISPATCHER`, default `true`). `SKIP LOCKED` makes multiple replicas safe.

**Phase 6.** Move transport to Redis Streams (§9.2, §17 stage 2): keep `core.outbox` as the write-side
source of truth, have a relay publish rows to a stream partitioned by workspace, and keep
`core.processed_events` dedupe in consumers. Not implemented.

## Consequences

- No lost events on successful writes; no events from rolled-back writes (`tests/test_events.py`).
- Consumers see eventual consistency (≈1 s typical).
- `core.outbox` and `core.processed_events` grow forever: a retention job is needed (_planned_; see RUNBOOK).
- The batch transaction holds row locks while handlers run on other pooled connections; a slow handler
  delays its batch. Acceptable at stage 1.
- The spec's "retries with jitter" is not met yet (no jitter); low risk with a single dispatcher.

## Alternatives considered

| Option | Why not |
|---|---|
| Publish to a broker after commit | Loses events if the process dies between commit and publish. |
| `LISTEN/NOTIFY` as the only transport | Notifications are lost while no listener is connected; still needs a table. Kept as a wake-up hint only. |
| Redis Streams / queue now | Extra infrastructure before stage 2 needs it. |
| Postgres logical replication / CDC (Debezium) | Heavy to operate; not available on all Supabase plans. |
