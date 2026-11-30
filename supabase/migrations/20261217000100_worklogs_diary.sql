-- Module: worklogs
-- Work log (diary): what a person worked on, day by day, with optional minutes, project and task.
-- Private to the author, except entries linked to a project, which that project's members can read.
-- task_id points at the Tasks module's entity; no cross-schema FK by design — it is validated
-- through the Tasks port and project_id is copied from the task.
create table worklogs.diary_entries (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  project_id uuid references core.projects(id) on delete set null,
  task_id uuid,
  log_date date not null,
  body text not null check (char_length(body) between 1 and 10000),
  minutes integer check (minutes is null or (minutes >= 1 and minutes <= 1440)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index diary_entries_ws_user_date_idx on worklogs.diary_entries (workspace_id, user_id, log_date desc);
create index diary_entries_project_idx on worklogs.diary_entries (project_id, log_date desc) where project_id is not null;
create index diary_entries_task_idx on worklogs.diary_entries (task_id) where task_id is not null;
create trigger diary_entries_touch before update on worklogs.diary_entries
  for each row execute function core.touch_updated_at();

alter table worklogs.diary_entries enable row level security;
grant select on worklogs.diary_entries to authenticated;
grant all on worklogs.diary_entries to service_role;
create policy diary_entries_read on worklogs.diary_entries for select to authenticated
  using (core.can_read_entity(workspace_id, project_id) and (user_id = auth.uid() or project_id is not null));
