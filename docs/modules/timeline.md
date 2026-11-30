# Module: timeline

Activity feed for each workspace, projected from **every** domain event. Reference implementation of a
full module (`modules/timeline/backend`: router, service, domain, repository, ports, events, schemas).

## Manifest summary (`modules/timeline/module.yaml`)

| Field | Value |
|---|---|
| key / version | `timeline` / `1.0.0` |
| category | `system` |
| system | **yes** — enabled on every new workspace, hidden from the picker, cannot be disabled |
| requires | — |
| scopes | `workspace, project` |
| workspace_types | `personal, organisation` |
| events_emitted | — |
| events_consumed | `*` |
| nav | `Activity` → `activity`, icon `activity`, order 90 |
| permissions | `timeline.read` (default mapping: workspace viewer / project viewer) |
| database_schema | `timeline` (table `entries`, see [DATA_MODEL](../DATA_MODEL.md#2-timeline-schema)) |

## Routes

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/workspaces/{workspace_id}/timeline` | `module_guard` + `timeline.read` (with `project_id` when given). Query: `limit` (default 30, max 100), `cursor`, `entity_type` + `entity_id`, `project_id`. Returns `{items, next_cursor}`; items filtered by `core.can_read_entity`, so guests see only their projects' entries. |

Web: `/w/[ws]/activity` (infinite list with "Load more"); `ActivityFeed` in the SDK reuses the same
endpoint for project and entity scopes.

## Events consumed

Consumer id `timeline:*`. `events.on_any_event`:

- skips events with no `workspace_id` and `org.member_joined`, `org.invitation_created`;
- builds a sentence with `domain.describe(type, payload)` — fixed phrases for workspace, project and link
  events, otherwise `"<verb> <entity> “<title|name|number>”"`; picks an icon by entity;
- `entity_ref`: entity = first part of the type, id from `<entity>_id`, `id` or `entity_id`;
- `project_id` from the payload (kept only if the project belongs to the workspace), `path` from the
  payload (relative to `/w/{ws}/`), `data` keeps `title`/`name`;
- inserts with `on conflict (event_id) do nothing` (idempotent on top of `core.processed_events`).

Payload conventions other modules should follow so entries are useful: `<entity>_id`, `title` or `name`,
`project_id` when project-scoped, `path`.

Only runs in workspaces where timeline is enabled (always, as a system module).

## Events emitted

None.

## Port

`TimelinePort.recent(conn, workspace_id, viewer_id, limit=10) -> list[dict]` — visibility-filtered recent
entries, via `ctx.port("timeline")`.

## Widgets

| id | Title | Size (default / min / max) | Requires |
|---|---|---|---|
| `timeline.recent` | Recent activity | 4×5 / 3×3 / 12×12 | `timeline.read` |

## Lifecycle

`on_purge` deletes `timeline.entries` for the workspace (only reachable if a system module were disabled,
which the API forbids). No `on_install`.

## Permissions

`timeline.read` — workspace viewer+ for workspace-level entries, project viewer+ (or manager) for
project entries. Outsiders get 404 from the guard.

Tests: `modules/timeline/tests/test_timeline.py` (phrasing, projection with visibility for guests,
outsider 404).
