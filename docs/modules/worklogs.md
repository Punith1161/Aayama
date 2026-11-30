# Worklogs module (`worklogs`)

Time logged against tasks, projects or the workspace in general. **Requires `tasks`.** Schema `worklogs`,
migration `supabase/migrations/20261208000000_worklogs_init.sql`.

## Data

`worklogs.worklogs`: `user_id → core.users`, `task_id` (no FK — the task lives in another module's schema and is
validated through the Tasks port), `project_id → core.projects` (copied from the task when a task is given),
`work_date date`, `minutes int` (1–1440), `note`, `billable bool`, `created_by`, timestamps.
RLS: read-only for `authenticated` via `core.can_read_entity(workspace_id, project_id)`.

## Permissions

| Capability | Workspace role | Project role | Used for |
|---|---|---|---|
| `worklog.read` | viewer | viewer | lists, totals |
| `worklog.create` | editor | contributor | logging your own time |
| `worklog.update` | manager | lead | editing **someone else's** log |
| `worklog.delete` | manager | lead | deleting **someone else's** log |

Your own logs can always be edited or deleted while you can still read their scope (not in archived
workspaces). Changes to other people's logs are audited.

## HTTP API (`/api/v1/workspaces/{ws}` …)

| Method & path | Notes |
|---|---|
| `GET /worklogs` | `user=me\|all\|<uuid>`, `project_id`, `task_id`, `from`, `to` (dates); cursor pagination; returns `total_minutes` for the whole filter |
| `POST /worklogs` | `{task_id?, project_id?, work_date, minutes, note?, billable?}`; `Idempotency-Key`; 422 if the task is unknown/invisible or the project doesn't match the task |
| `GET /worklogs/{id}` | `ETag` |
| `PATCH /worklogs/{id}` | `If-Match` (412 when stale) |
| `DELETE /worklogs/{id}` | |
| `GET /worklog-totals?project_id=&from=&to=` | `{minutes, billable_minutes, members:[{user, minutes, billable_minutes}]}` |

## Events

`worklog.logged@1` — `{worklog_id, title: "1h 30m on <task>", project_id, path: "time?week=<monday>", user_id,
task_id, minutes, billable, work_date}`.

No events consumed.

## Port — `ctx.port("worklogs")` (`WorklogsPort`)

```python
await port.totals_for_project(conn, project_id)   # {"minutes": n, "billable_minutes": n}; caller authorises
```

## Dependencies on other modules

Only `ctx.port("tasks").get_task(conn, workspace_id, task_id, viewer_id)` — never the tasks tables.

## Frontend

* `/w/{ws}/time` — weekly timesheet (`?week=<monday>`): grid of task/project rows × days with row/day totals;
  click a cell to log time for that day; entry list with edit/delete for your own logs.
* Log time dialog (task or project via the SDK `EntityPicker`, duration like `1h30`, `45m`, `1:15`, billable flag).
* Start/stop timer, persisted per workspace in `localStorage` (synced across tabs); stopping creates a worklog.
* Project tab `time`: totals per member (all time / month / week) and recent entries.
* Widget `worklogs.this_week`; Today section shows time logged today.
