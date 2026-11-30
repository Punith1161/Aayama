-- Module: worklogs
-- Time logged by a person against a task and/or project (or the workspace in general).
-- task_id points at the Tasks module's entity; no cross-schema FK by design — it is validated
-- through the Tasks port and project_id is copied from the task.
create schema if not exists worklogs;

create table worklogs.worklogs (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  task_id uuid,
  project_id uuid references core.projects(id) on delete cascade,
  work_date date not null,
  minutes integer not null check (minutes > 0 and minutes <= 1440),
  note text not null default '' check (char_length(note) <= 2000),
  billable boolean not null default false,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index worklogs_ws_user_date_idx on worklogs.worklogs (workspace_id, user_id, work_date desc);
create index worklogs_project_idx on worklogs.worklogs (project_id, work_date) where project_id is not null;
create index worklogs_task_idx on worklogs.worklogs (task_id) where task_id is not null;
create trigger worklogs_touch before update on worklogs.worklogs for each row execute function core.touch_updated_at();

alter table worklogs.worklogs enable row level security;
grant usage on schema worklogs to authenticated, service_role;
grant select on all tables in schema worklogs to authenticated;
grant all on all tables in schema worklogs to service_role;
create policy worklogs_read on worklogs.worklogs for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
