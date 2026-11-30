-- Module: tasks
-- Team collaboration: who assigned / accepted / started a task, a per-task activity log (history timeline)
-- and once-per-day due reminders.

alter table tasks.tasks add column if not exists assigned_by uuid references core.users(id) on delete set null;
alter table tasks.tasks add column if not exists assigned_at timestamptz;
alter table tasks.tasks add column if not exists accepted_at timestamptz;
alter table tasks.tasks add column if not exists started_at timestamptz;
alter table tasks.tasks add column if not exists blocked_reason text;
create index if not exists tasks_assigned_by_idx on tasks.tasks (workspace_id, assigned_by) where assigned_by is not null;

-- ---------------------------------------------------------------------------
-- Activity log: one row per meaningful change (who, what, when, from -> to).
-- ---------------------------------------------------------------------------
create table tasks.task_activity (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  task_id uuid not null references tasks.tasks(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  actor_id uuid references core.users(id) on delete set null,
  kind text not null check (kind in ('created','assigned','accepted','status','priority','due_date','title',
                                     'milestone','comment','time_logged')),
  from_value text,
  to_value text,
  note text not null default '',
  data jsonb not null default '{}'::jsonb,
  source_event_id uuid unique,                     -- idempotency for activity written by event consumers
  created_at timestamptz not null default now()
);
create index task_activity_task_idx on tasks.task_activity (task_id, created_at);
create index task_activity_project_actor_idx on tasks.task_activity (project_id, actor_id, created_at desc);
create index task_activity_ws_idx on tasks.task_activity (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Due reminders sent (dedupe: once per task, person, kind and day).
-- ---------------------------------------------------------------------------
create table tasks.task_reminders (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  task_id uuid not null references tasks.tasks(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  kind text not null check (kind in ('due_tomorrow','overdue')),
  day date not null,
  created_at timestamptz not null default now(),
  primary key (task_id, user_id, kind, day)
);
create index task_reminders_ws_idx on tasks.task_reminders (workspace_id);

-- ---------------------------------------------------------------------------
-- RLS: read-only for `authenticated`, same visibility as the task; writes only through the API.
-- ---------------------------------------------------------------------------
alter table tasks.task_activity enable row level security;
alter table tasks.task_reminders enable row level security;
grant select on tasks.task_activity, tasks.task_reminders to authenticated;
grant all on tasks.task_activity, tasks.task_reminders to service_role;

create policy task_activity_read on tasks.task_activity for select to authenticated
  using (exists (select 1 from tasks.tasks t where t.id = task_id and core.can_read_entity(t.workspace_id, t.project_id)));
create policy task_reminders_read on tasks.task_reminders for select to authenticated
  using (user_id = auth.uid()
         and exists (select 1 from tasks.tasks t where t.id = task_id and core.can_read_entity(t.workspace_id, t.project_id)));
