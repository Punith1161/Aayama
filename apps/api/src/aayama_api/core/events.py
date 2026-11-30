"""Domain events via the transactional outbox (ADR-0003).

* `publish()` inserts into core.outbox inside the caller's transaction.
* `Dispatcher` reads unpublished rows and delivers them to in-process consumers.
  Each consumer runs in its own transaction and records the event id in
  core.processed_events, which makes delivery idempotent (at-least-once + dedupe).
* Failures back off exponentially; after `outbox_max_attempts` the row is dead-lettered
  and can be replayed with `replay_dead_letters()`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from aayama_api.core.db import as_json, execute, fetch_all, fetch_one

log = logging.getLogger("aayama.events")


@dataclass(frozen=True)
class Event:
    id: uuid.UUID
    type: str
    version: int
    occurred_at: datetime
    workspace_id: uuid.UUID | None
    actor_id: uuid.UUID | None
    payload: dict[str, Any]
    trace_id: str | None = None

    @property
    def key(self) -> str:
        return f"{self.type}@{self.version}"


Handler = Callable[[AsyncConnection, Event], Awaitable[None]]


def parse_event_key(key: str) -> tuple[str, int]:
    """'task.completed@1' -> ('task.completed', 1). '*' subscribes to everything."""
    if key == "*":
        return "*", 0
    name, _, ver = key.partition("@")
    return name, int(ver or 1)


async def publish(
    conn: AsyncConnection,
    type: str,
    payload: dict[str, Any],
    *,
    workspace_id: uuid.UUID | None,
    actor_id: uuid.UUID | None,
    version: int = 1,
    trace_id: str | None = None,
) -> uuid.UUID:
    row = await fetch_one(
        conn,
        """insert into core.outbox (type, version, workspace_id, actor_id, payload, trace_id)
           values (:t, :v, :w, :a, cast(:p as jsonb), :tr) returning id""",
        t=type, v=version, w=workspace_id, a=actor_id, p=as_json(payload), tr=trace_id,
    )
    assert row is not None
    return uuid.UUID(str(row["id"]))


@dataclass
class Subscription:
    consumer: str           # unique, e.g. "timeline:task.completed@1"
    type: str               # event type or "*"
    version: int
    handler: Handler


@dataclass
class EventBus:
    subscriptions: list[Subscription] = field(default_factory=list)

    def subscribe(self, consumer: str, event_key: str, handler: Handler) -> None:
        t, v = parse_event_key(event_key)
        self.subscriptions.append(Subscription(consumer=f"{consumer}:{event_key}", type=t, version=v, handler=handler))

    def matching(self, ev: Event) -> list[Subscription]:
        return [s for s in self.subscriptions if s.type == "*" or (s.type == ev.type and s.version == ev.version)]


def _to_event(row: dict[str, Any]) -> Event:
    return Event(
        id=row["id"], type=row["type"], version=row["version"], occurred_at=row["occurred_at"],
        workspace_id=row["workspace_id"], actor_id=row["actor_id"], payload=row["payload"] or {},
        trace_id=row["trace_id"],
    )


class Dispatcher:
    def __init__(self, engine: AsyncEngine, bus: EventBus, *, max_attempts: int = 8,
                 enabled_check: Callable[[AsyncConnection, uuid.UUID | None, str], Awaitable[bool]] | None = None):
        self.engine = engine
        self.bus = bus
        self.max_attempts = max_attempts
        self.enabled_check = enabled_check
        self._task: asyncio.Task[None] | None = None
        self._stop = asyncio.Event()

    async def _deliver(self, ev: Event, sub: Subscription) -> None:
        async with self.engine.begin() as conn:
            inserted = await execute(
                conn,
                "insert into core.processed_events (consumer, event_id) values (:c, :e) on conflict do nothing",
                c=sub.consumer, e=ev.id,
            )
            if not inserted:
                return  # already processed — idempotent no-op
            module_key = sub.consumer.split(":", 1)[0]
            if self.enabled_check and not await self.enabled_check(conn, ev.workspace_id, module_key):
                return  # module disabled in this workspace: event subscriptions are off
            await sub.handler(conn, ev)

    async def process_batch(self, limit: int = 100) -> int:
        async with self.engine.begin() as conn:
            rows = await fetch_all(
                conn,
                """select * from core.outbox
                   where published_at is null and dead_lettered_at is null
                     and (attempts = 0 or occurred_at + (interval '1 second' * power(2, attempts)) < now())
                   order by occurred_at limit :n for update skip locked""",
                n=limit,
            )
            for row in rows:
                ev = _to_event(row)
                error: str | None = None
                for sub in self.bus.matching(ev):
                    try:
                        await self._deliver(ev, sub)
                    except Exception as exc:  # consumer failure must not block others
                        log.exception("event consumer failed", extra={"consumer": sub.consumer, "event": ev.key})
                        error = f"{sub.consumer}: {exc!r}"[:2000]
                if error is None:
                    await execute(conn, "update core.outbox set published_at = now() where id = :i", i=ev.id)
                else:
                    await execute(
                        conn,
                        """update core.outbox set attempts = attempts + 1, last_error = :e,
                             dead_lettered_at = case when attempts + 1 >= :m then now() end
                           where id = :i""",
                        e=error, m=self.max_attempts, i=ev.id,
                    )
            return len(rows)

    async def drain(self, max_rounds: int = 20) -> None:
        """Process until the outbox is empty (used by tests and the CLI)."""
        for _ in range(max_rounds):
            if await self.process_batch() == 0:
                return

    async def run_forever(self, poll_interval: float) -> None:
        while not self._stop.is_set():
            try:
                n = await self.process_batch()
            except Exception:
                log.exception("outbox dispatcher iteration failed")
                n = 0
            if n == 0:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._stop.wait(), timeout=poll_interval)

    def start(self, poll_interval: float) -> None:
        self._stop.clear()
        self._task = asyncio.create_task(self.run_forever(poll_interval))

    async def stop(self) -> None:
        self._stop.set()
        if self._task:
            await self._task


async def replay_dead_letters(conn: AsyncConnection, event_ids: list[uuid.UUID] | None = None) -> int:
    if event_ids:
        return await execute(
            conn,
            "update core.outbox set dead_lettered_at = null, attempts = 0 where id = any(:ids)", ids=event_ids,
        )
    return await execute(conn, "update core.outbox set dead_lettered_at = null, attempts = 0 "
                               "where dead_lettered_at is not null")
