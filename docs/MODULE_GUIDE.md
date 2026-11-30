# Module guide — how to write an Aayama module

A module is a folder under `modules/<key>/`. It is enabled per workspace and talks to the rest of the
platform only through its **manifest**, its **port**, **events**, **links**, and the **SDKs**.

```
modules/<key>/
├─ __init__.py                 # empty; makes `modules.<key>` a package (import-linter needs it)
├─ module.yaml                 # the public contract (validated at startup)
├─ backend/                    # Python package: modules.<key>.backend
│  ├─ __init__.py              # exports `module = BackendModule(...)`  ← the ONLY public import
│  ├─ ports.py                 # public interface other modules may call via registry.get_port(key)
│  ├─ schemas.py               # Pydantic request/response models
│  ├─ domain.py                # pure rules, no framework imports
│  ├─ repository.py            # the only place SQL is written
│  ├─ service.py               # use cases: authorise → repository → events → audit
│  ├─ router.py                # FastAPI routes (HTTP only)
│  └─ events.py                # handlers for events_consumed
├─ frontend/                   # compiled into apps/web via the @modules alias
│  ├─ index.tsx                # `export default defineModule({...})`
│  └─ …                        # pages, widgets, api client
└─ tests/test_*.py             # pytest; uses fixtures from aayama_api.testing.plugin
supabase/migrations/<yyyymmddhhmmss>_<key>_<desc>.sql   # module's schema (CI checks ownership)
```

Reference implementations: `modules/timeline` (events + widget + API) and `modules/projects`
(frontend-only module whose data lives in the kernel).

## 1. Manifest (`module.yaml`)

```yaml
key: tasks                      # snake_case, equals folder name
version: 1.0.0                  # semver; bump on any manifest/port/event change
name: Tasks
category: work                  # work | money | life | collaboration | system
icon: check-square              # see ICONS in apps/web/src/sdk/components.tsx
description: Plan and track work with boards, lists, and subtasks.
system: false                   # true = enabled by default, hidden from the picker
requires: []                    # hard deps; enabling auto-enables them, disabling them cascades
optional_with: [projects, calendar]
scopes: [workspace, project]    # "project" = contributes project tabs / project-scoped rows
workspace_types: [personal, organisation]
recommended_for: [personal, office, freelance]   # onboarding templates that pre-tick it
capabilities_provided: [linkable:task, search:provider, timeline:source]
events_emitted: [task.created@1, task.completed@1, task.assigned@1]
events_consumed: [meeting.action_item_created@1]
nav:
  - { label: Tasks, path: tasks, icon: check-square, order: 20 }   # first segment unique platform-wide
widgets:
  - { id: tasks.my_open, title: My open tasks, description: …, default_size: [4, 4], min_size: [3, 3], max_size: [8, 10],
      capabilities_required: [task.read] }
permissions:                    # strings get default role mapping; objects override
  - task.read                   # *.read        → ws viewer / project viewer
  - task.create                 # anything else → ws editor / project contributor
  - task.delete                 # *.delete|manage|approve → ws editor / project lead
  - { key: task.assign, min_workspace_role: editor, min_project_role: lead }
actions_provided:               # automation actions (see automations module)
  - { key: tasks.create_task, title: Create a task, params_schema: { title: string } }
database_schema: tasks
phase: 3
```

## 2. Backend contract

`modules/<key>/backend/__init__.py` must export:

```python
from aayama_api.sdk import BackendModule
from .router import router
from .service import TasksPortImpl, resolve_tasks, search_tasks, on_purge, project_stats
from .events import on_action_item

module = BackendModule(
    router=router,                                   # mounted at /api/v1/workspaces/{workspace_id}
    port=TasksPortImpl(),                            # other modules: ctx.port("tasks")
    event_handlers={"meeting.action_item_created@1": on_action_item},
    linkables={"task": resolve_tasks},               # must match linkable:task in the manifest
    search=search_tasks,
    actions={"tasks.create_task": create_task_action},
    on_install=None, on_purge=on_purge,
    project_stats=project_stats,                     # feeds project progress bars
)
```

Rules (enforced by import-linter in CI):

* Import the kernel **only** from `aayama_api.sdk`.
* Import another module **only** from its index `modules.<other>.backend` — never `…backend.service` etc.
  Prefer events and `ctx.port("other")` over imports.
* Never query another module's schema. Foreign keys only to `core.workspaces`, `core.users`, `core.projects`.

### Routes

```python
from fastapi import APIRouter, Depends
from aayama_api.sdk import ModuleContext, module_context

router = APIRouter()
ctx_dep = module_context("tasks")

@router.post("/tasks", status_code=201)
async def create(body: TaskCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)):
    await ctx.ensure("task.create", project_id=body.project_id)     # capability check (project-aware)
    return await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create(ctx, body))
```

The platform guard runs before every module route: workspace exists, caller has access (member or project
guest), module is enabled (404 `module-disabled` otherwise). **You still must call `ctx.ensure(...)`.**

`ModuleContext` gives you `conn` (the request's transaction — the unit of work), `actor`, `workspace`
(id, slug, type, currency, timezone, archived), `ensure/can`, `publish(type, payload, version)`, `audit(...)`,
`port(key)`, `module_enabled(key)`, and `visible_sql()` for read filters.

### Reads must respect visibility

Rows with a `project_id` are visible to project members (and workspace managers); rows without one to
workspace members. Use the SQL helper in every list/search/linkable query:

```sql
select … from tasks.tasks t
where t.workspace_id = :ws and core.can_read_entity(t.workspace_id, t.project_id, :viewer_id)
```

### Writes, events, audit

Write business rows, `await ctx.publish("task.completed", {...})`, and `await ctx.audit(...)` (for
deletions and permission-relevant changes) on the same `ctx.conn`. They commit together (transactional
outbox). Event payloads are **public contracts**: include ids and the fields consumers need. Conventions the
Timeline relies on: `<entity>_id` (e.g. `task_id`), `title` or `name`, `project_id` when project-scoped,
and `path` (relative to `/w/{ws}/`, e.g. `tasks?task=<id>`) so the activity entry links back. For
owner-private rows outside any project (personal mail, expense claims) add `_visible_to: <user id>` so
the Timeline shows the entry only to that person. Breaking changes → new version (`task.completed@2`), keep emitting @1 for one
minor release.

### Event handlers

```python
async def on_action_item(conn: AsyncConnection, ev: Event) -> None: ...
```

Runs in its own transaction after the producer commits. Delivery is at-least-once; the platform dedupes
per consumer, but keep handlers idempotent anyway (e.g. `on conflict do nothing` on a source-event column).
Handlers only run for workspaces where your module is enabled. Use `aayama_api.sdk.publish(conn, …)` to
emit follow-up events.

### Linkables and search

```python
async def resolve_tasks(conn, workspace_id, ids, viewer_id) -> list[EntitySummary]
async def search_tasks(conn, workspace_ids, q, viewer_id, limit) -> list[EntitySummary]
```

`EntitySummary.path` is relative to `/w/{wsSlug}/` (e.g. `tasks?task=<id>`), so a link opens the same state.

### HTTP conventions

Plural kebab-case paths, `PATCH` partial update, cursor pagination (`Page`, `encode_cursor`,
`decode_cursor`, `clamp_limit`), `Idempotency-Key` on creates (`idempotent(...)`), `ETag` + `If-Match`
on mutable resources (`etag_of`, `set_etag`, `check_if_match`), domain errors from the SDK
(`NotFound`, `Forbidden`, `Conflict`, `ValidationFailed`) become RFC 7807 responses.
Money: `bigint` minor units + `char(3)` currency, never floats (`Money` in the SDK).

## 3. Migration

`supabase/migrations/<timestamp>_<key>_init.sql` — timestamps must be unique; use the module's reserved
range from `docs/ROADMAP.md`. Template:

```sql
-- Module: tasks
create schema if not exists tasks;

create table tasks.tasks (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  …,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on tasks.tasks (workspace_id);
create trigger tasks_touch before update on tasks.tasks for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table tasks.tasks enable row level security;
grant usage on schema tasks to authenticated, service_role;
grant select on all tables in schema tasks to authenticated;
grant all on all tables in schema tasks to service_role;
create policy tasks_read on tasks.tasks for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
```

Invariants: every table has `workspace_id NOT NULL` → `core.workspaces`; money is `bigint` + `char(3)`;
timestamps `timestamptz`; calendar dates `date`. Never touch another schema (CI rejects it).
Expand → migrate → contract: never drop a column in the release that stops using it.

## 4. Frontend contract

`modules/<key>/frontend/index.tsx`:

```tsx
"use client";
import { defineModule } from "@aayama/sdk";
export default defineModule({
  key: "tasks",
  pages: { tasks: TasksPage },                  // keyed by nav path first segment; gets {workspace, segments, searchParams}
  widgets: { "tasks.my_open": MyOpenTasks },    // keyed by manifest widget id; gets {workspace, widgetId, size}
  projectTabs: [{ key: "tasks", label: "Tasks", order: 10, Component: ProjectTasks }],
  Today: TodayTasks,                            // section on /today
  quickCapture: [{ id: "tasks.capture", label: "Task", match, preview, run }],
});
```

Import only `@aayama/sdk`, `@aayama/ui`, third-party packages, and your own files (ESLint boundaries).
Use TanStack Query with keys `["workspace", ws.id, "<resource>", filters]`, optimistic updates with
rollback for drags/checkboxes, and SDK components: `PageHeader`, `KiriEmpty`, `ErrorState`,
`LoadingRows`, `LinkedItemsPanel`, `EntityPicker`, `ActivityFeed`, `CommentThread`, `OwnerAvatar`,
`MemberStack`, `RoleChip`, `usePermission(cap, {projectId})`. Design tokens are CSS variables
(`var(--surface)`, `var(--muted)`, `var(--accent)` …) — see `docs/DESIGN_SYSTEM.md`.

Every view designs four states: **loading**, **empty** (one clear next action), **error**, **no permission**.
Keyboard accessible, reduced-motion safe, responsive at 360/768/1440 px.

## 5. Tests

Put tests in `modules/<key>/tests/test_*.py`. Fixtures (`api`, `make_user`, `dispatcher`, `migrated_dsn`)
come from the shared plugin and run against real Postgres with all migrations applied:

```python
async def test_complete_task_writes_event(api, make_user, dispatcher):
    u = await make_user("u")
    ws = await api.create_workspace(u, "WS", modules=["tasks"])
    t = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/tasks", u, 201, json={"title": "A"})
    await api.req("PATCH", f"/api/v1/workspaces/{ws['id']}/tasks/{t['id']}", u, 200, json={"status": "done"})
    await dispatcher.drain()
```

Cover: permissions (viewer can't write, outsider gets 404, guest only sees their project), the
module-disabled guard, events emitted/consumed, linkable/search visibility.

Run one module: `cd apps/api && uv run pytest -c pyproject.toml --rootdir . ../../modules/<key>`
(the plain path form doesn't pick up `pyproject.toml`). Whole suite: `cd apps/api && uv run pytest`.

## 6. Definition of Done

See BUILD_PROMPT §22. In short: manifest + `docs/modules/<key>.md` (port, events, routes), boundaries
pass, own-schema migration with RLS, permissions in manifest, four UI states, a11y, telemetry via the
platform middleware, tests green.

## 7. Extension points

### Scheduled jobs

```python
from aayama_api.sdk import ScheduledJob

async def mark_overdue(conn) -> int:          # runs in its own transaction; return rows affected
    ...                                       # emit events with aayama_api.sdk.publish(conn, ...)

module = BackendModule(..., jobs={"invoices.mark_overdue": ScheduledJob(handler=mark_overdue, every_minutes=60)})
```

Jobs run in the API worker loop at most once per interval across replicas (advisory lock +
`core.job_runs`). Run one now: `python -m aayama_api.cli run-job invoices.mark_overdue`. Jobs span all
workspaces, so filter to workspaces where your module is enabled
(`join core.workspace_modules m on m.workspace_id = x.workspace_id and m.module_key = 'invoices' and m.enabled`).

### File storage (Strategy)

```python
from aayama_api.sdk import check_upload, get_storage, object_path, StorageError
check_upload(mime_type, size_bytes)                          # MIME allow-list + 25 MB cap
path = object_path(ctx.workspace.id, "documents", filename)  # <ws>/<module>/<uuid>/<safe name>
up = await get_storage().signed_upload("documents", path)    # client PUTs the file to up.url
url = await get_storage().signed_download("documents", path) # 5-minute signed URL
```

Buckets are private. Supabase Storage is used when `SUPABASE_SERVICE_ROLE_KEY` is set, otherwise an
in-memory double (tests/local). A virus-scanning hook is a later Strategy; record `scan_status` if needed.

### Automation actions

Declare in `actions_provided` and register the handler in `BackendModule.actions`:

```python
async def create_task_action(conn, workspace_id, params, event) -> dict: ...   # returns a result for the run log
```

The Automations module discovers them with `aayama_api.sdk.registered_actions()`; event handlers and
jobs (no `ModuleContext`) can check `await module_enabled(conn, workspace_id, "tasks")`.
