# Automations (`automations`)

System module (enabled in every workspace, hidden from the picker). Rules are data (§9.3):
**trigger** (event key) + **condition** (JSON predicate) + **action** (registered action key + params).

- Schema: `automations` — `rules`, `rule_runs` (migration `20261215000000_automations_init.sql`).
- Permissions: `automation.read` (workspace viewer+), `automation.manage` (workspace **manager**).
- Events consumed: `"*"`. Events emitted: none.
- Widget: `automations.recent_runs`. Nav: `automations`.

## Condition language

```json
{"all": [
  {"field": "payload.priority", "op": "in", "value": ["high", "urgent"]},
  {"not": {"field": "payload.project_id", "op": "exists"}}
]}
```

| Node | Meaning |
|---|---|
| `{}` | always true |
| `{"all": [...]}` | every child true (empty → true) |
| `{"any": [...]}` | some child true (empty → false) |
| `{"not": c}` | negation |
| `{"field", "op", "value"}` | leaf |

`field` is a dotted path into the event envelope: `type`, `key` (`task.completed@1`), `version`, `actor_id`,
`workspace_id`, `occurred_at`, `payload.<path>` (numeric segments index lists).

Ops: `eq`, `ne`, `in` (value is a list), `contains` (case-insensitive substring, list membership or object key),
`gt|gte|lt|lte` (numbers, or strings compared lexicographically — works for ISO dates), `exists` (value
`true`/`false`, default `true`). A missing or `null` field makes every op false except `ne` and `exists: false`.
Booleans never compare as numbers. Limits: 8 levels of nesting, 50 leaves. Invalid rules are rejected with
422 and a path such as `condition.all[1].op: must be one of …`.

## Params templating

String params may contain `{{payload.title}}`, `{{actor_id}}`, `{{type}}` … Placeholders are pure path lookups
(no expressions, no eval); a missing path renders as an empty string, objects render as JSON.

## Engine (event handler on `*`)

For each enabled rule in the event's workspace with `trigger_type == ev.key`:

1. Evaluate the condition. Non-matching rules leave no run record.
2. Claim `(rule_id, event_id)` in `rule_runs` (unique). Re-delivered events find the claim and do nothing,
   so an action runs at most once per rule per event.
3. If `payload._automation_depth >= 3` → `skipped` (loop protection).
4. Unknown action → `failed`. Action's module disabled in the workspace (`module_enabled`) → `skipped`.
5. Run the handler `(conn, workspace_id, params, event)` inside a SAVEPOINT. Exceptions roll back only that
   action's writes and are recorded as `failed`; other rules keep running.

### Writing actions in other modules

Declare in `actions_provided` (with `params_schema`) and register in `BackendModule.actions`. `params_schema`
entries are either a bare type (`title: string`) or `{type: string|number|boolean|enum, title, description,
required, default, enum}` — the builder generates its form from it.

The engine passes `params["_automation_depth"]` (= triggering event's depth + 1). **An action that publishes
events must copy it into the payload** (`{"...": ..., "_automation_depth": params["_automation_depth"]}`)
so chains of rules stop after 3 levels.

## Built-in action

`automations.notify` — in-app notification via `notify()`.
Params: `user` (`"actor"`, `"assignee"` → `payload.assignee_id`, or a user id), `title`, `body`.
The recipient must be able to read the event's workspace/project (else `failed`). If the payload has a
relative `path`, the notification links to `/w/<slug>/<path>`.

## Routes (under `/api/v1/workspaces/{ws}`)

| Method | Path | Capability | Notes |
|---|---|---|---|
| GET | `/automations/rules` | read | includes `last_run_status`, `last_run_at` |
| POST | `/automations/rules` | manage | `Idempotency-Key` supported; 422 on invalid rule |
| GET | `/automations/rules/{id}` | read | `ETag` |
| PATCH | `/automations/rules/{id}` | manage | optional `If-Match` (412 when stale) |
| DELETE | `/automations/rules/{id}` | manage | audited |
| POST | `/automations/rules/{id}/test` | read | `{payload, actor_id?}` → `{matched, would_run, reason, params}`; no side effects |
| POST | `/automations/dry-run` | read | same for an unsaved rule `{rule, payload}` |
| GET | `/automations/runs` | read | cursor pagination; filters `rule_id`, `status` |
| GET | `/automations/catalogue` | read | `{triggers: events_emitted of enabled modules, actions: [{key,title,module,enabled,params_schema}]}` |

## Port

`AutomationsPort.enabled_rule_count(conn, workspace_id, trigger_type) -> int`.

## Notes / limits

- Core events (`workspace.*`, `link.created`) are not in any manifest, so the catalogue only lists them if a
  module manifest declares them (e.g. `projects` lists `project.*`); the builder allows typing any event key.
- On purge all rules and runs of the workspace are deleted.
