# Tasks module (`tasks`)

Boards, lists, subtasks, comments, dependencies and project milestones. Schema `tasks`, migration
`supabase/migrations/20261202000000_tasks_init.sql`.

## Data

| Table | Purpose |
|---|---|
| `tasks.tasks` | title, description, status `todo\|in_progress\|blocked\|done`, priority `low\|medium\|high\|urgent`, `due_date date`, `assignee_id → core.users`, `project_id → core.projects` (nullable), `milestone_id`, `position` (board order within a status column), `completed_at` (set iff status = done, enforced by a CHECK), `source_event_id` (unique, idempotent event-created tasks) |
| `tasks.milestones` | `project_id` required, title, `due_date`, `completed_at` |
| `tasks.task_labels` / `tasks.task_label_assignments` | workspace label vocabulary (unique by lower(name)) and the task ↔ label join |
| `tasks.subtasks` | checklist items |
| `tasks.task_comments` | comments |
| `tasks.task_dependencies` | `blocker_id` blocks `blocked_id` (cycles rejected) |

RLS: read-only for `authenticated`; tasks/milestones use `core.can_read_entity(workspace_id, project_id)`,
child tables inherit visibility from their task.

## Permissions

| Capability | Workspace role | Project role |
|---|---|---|
| `task.read` | viewer | viewer |
| `task.create`, `task.update` | editor | contributor |
| `task.delete` | editor | lead |
| `task.assign` (assigning someone other than yourself) | editor | contributor |
| `milestone.manage` | editor | lead |

Workspace managers act on every project. Project guests (no workspace role) can list tasks across the
workspace, but every query is narrowed to their projects. An assignee must be able to read the task
(`core.can_read_entity(ws, project, assignee)`), otherwise 422.

## HTTP API (`/api/v1/workspaces/{ws}` …)

| Method & path | Notes |
|---|---|
| `GET /tasks` | filters: `status` (repeat or comma list), `assignee=me\|none\|<uuid>`, `project_id`, `no_project`, `milestone_id`, `priority`, `label`, `q`, `due=overdue\|today\|today_or_overdue\|soon\|none`, `open`, `sort=position\|due`; cursor pagination (`cursor`, `limit` ≤ 200) |
| `GET /projects/{project_id}/tasks` | same, scoped to a project |
| `POST /tasks` | `Idempotency-Key` supported; `labels: ["name"]` upserts labels |
| `GET /tasks/{id}` | detail with subtasks, `blocked_by`, `blocking`; returns `ETag` |
| `PATCH /tasks/{id}` | partial update; honours `If-Match` (412 on a stale ETag) |
| `POST /tasks/{id}/move` | board drag & drop: `{status, after_id?, before_id?}` |
| `DELETE /tasks/{id}` | audited |
| `POST/PATCH/DELETE /tasks/{id}/subtasks[/{sid}]` | checklist |
| `GET/POST /tasks/{id}/comments` | `{id, body, author:{id,display_name,avatar_url}, created_at}` (SDK `CommentThread`) |
| `POST /tasks/{id}/dependencies`, `DELETE /tasks/{id}/dependencies/{blocker_id}` | |
| `GET /task-assignees?project_id=` | people who can be assigned in that scope |
| `GET /task-labels` | |
| `GET/POST /milestones`, `PATCH/DELETE /milestones/{id}` | `PATCH {completed: true}` emits `milestone.completed` |

## Events emitted (payloads are public contracts)

All task events carry `{task_id, title, project_id, path: "tasks?task=<id>", assignee_id, status, priority, due_date}`.

| Event | Extra fields / when |
|---|---|
| `task.created@1` | on create (HTTP, port, automation action, action-item event) |
| `task.updated@1` | `changed: [field…]` — not emitted for pure reorders |
| `task.completed@1` | status transitions to `done` |
| `task.assigned@1` | assignee set/changed (`previous_assignee_id`); the assignee also gets an in-app `notify()` |
| `task.deleted@1` | `path: null` |
| `milestone.completed@1` | `{milestone_id, title, project_id, path: "projects/<slug>/milestones?milestone=<id>", assignee_id: null, total, done}` |

## Events consumed

`meeting.action_item_created@1` — `{item_id, meeting_id, title, assignee_id|null, due_date|null, project_id|null}`
→ creates a task with `source_event_id = event.id` (`on conflict do nothing`, so replays never duplicate). An
unknown project or an assignee without access is dropped rather than failing the event.

## Port — `ctx.port("tasks")` (`TasksPort`)

```python
await port.get_task(conn, workspace_id, task_id, viewer_id=None)        # dict | None; viewer_id filters visibility
await port.list_for_project(conn, workspace_id, project_id, viewer_id, open_only=False)
await port.create_task(conn, workspace_id, actor_id, title=..., project_id=None, assignee_id=None,
                       due_date=None, description="", priority="medium")   # caller authorises first
```

Returned dicts: `{id, workspace_id, project_id, milestone_id, title, status, priority, due_date, assignee_id, completed_at, path}`.

## Other platform hooks

* Linkables `task`, `milestone`; search provider (title match, visibility-filtered).
* `project_stats`: `{total, done, overdue}` tasks per project (feeds project progress bars).
* Automation action `tasks.create_task` — params `{title, due_in_days?, assignee_id?}`; uses the triggering
  event's `project_id` when present.
* `on_purge` deletes every row of the workspace.

## Frontend

* `/w/{ws}/tasks` — board (default) or list (`?view=list`); filters in the query string
  (`?status=blocked&assignee=me&priority=high&label=x&due=overdue&q=…`); `?task=<id>` opens the deep-linkable
  detail drawer (fields, checklist, dependencies, linked items, comments, activity).
* Board: @dnd-kit columns with optimistic reorder + rollback; keyboard: Space to pick up / arrows / Space to drop
  (dnd-kit announcements), or Alt + arrow keys on a focused card; Enter opens the task.
* Project tabs `tasks` and `milestones` (leads manage milestones; progress per milestone).
* Widgets `tasks.my_open`, `tasks.due_soon`, `tasks.overdue`; `Today` section (mine, due today or overdue).
* Quick capture “Task”: `Call bank tomorrow !high #finance @me` → “Task: Call bank · due Tue 1 Dec · high · #finance · assigned to me”.
  Understands today, tomorrow, (next) weekday, in N days, (on) 12 Dec / Dec 12, `!low|medium|high|urgent`, `#label`, `@me`.

## Team collaboration (v1.1)

Migration `20261217000200_tasks_activity.sql`: `tasks.tasks` gains `assigned_by`, `assigned_at`, `accepted_at`,
`started_at`, `blocked_reason`; new `tasks.task_activity` (history: who, kind, from → to, note) and
`tasks.task_reminders` (due-reminder dedupe). Same read RLS as the parent task.

| Route | Purpose |
|---|---|
| `POST /tasks/{id}/actions/{start\|pause\|block\|done\|reopen}` `{reason?}` | Work actions (`task.update`); `block` needs a reason |
| `POST /tasks/{id}/accept` | Assignee acknowledges; notifies the assigner |
| `GET /tasks/{id}/activity` | History timeline (status, assignment, accept, comments, time logged) |
| `POST /tasks/bulk` `{task_ids, assignee_id?, status?, priority?}` | All-or-nothing bulk assign / status |
| `GET /projects/{pid}/task-team` | Per-member workload; everyone with `task.team.read` (project lead+/ws manager), else own row |
| `GET /tasks?assigned_by=me` | "Assigned by me" |

Notifications (in-app, `core.notifications`, link `/w/{ws}/tasks?task=<id>`, actor recorded, never the actor):
`task.assigned`, `task.unassigned`, `task.accepted`, `task.status_changed` / `task.completed` (project owner +
leads, creator, assigner, assignee), `task.commented`, `task.mentioned` (`@firstname`, `@fullname`, `@email-local`),
`task.due_soon` / `task.overdue` (job `tasks.due_reminders`, hourly, once per task/person/day; overdue also to the
assigner). Consumes `worklog.logged@1` → `time_logged` history rows. Frontend: drawer work bar, Time (Worklogs
API), History; "My tasks" view; list bulk bar; project tab "Team".
