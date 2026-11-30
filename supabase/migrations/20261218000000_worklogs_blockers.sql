-- Module: worklogs
-- Project blockers: anything that stops or slows a project (waiting on the client, a vendor, an internal
-- decision...). A blocker runs from started_on until resolved_on (null while it is still open). When
-- pauses_work is true the days in between count as paused time on the project's timeline.
create table worklogs.project_blockers (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid not null references core.projects(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  category text not null default 'other' check (category in ('client', 'internal', 'vendor', 'technical', 'other')),
  details text check (details is null or char_length(details) <= 5000),
  started_on date not null,
  resolved_on date,
  pauses_work boolean not null default true,
  created_by uuid not null references core.users(id) on delete cascade,
  resolved_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (resolved_on is null or resolved_on >= started_on)
);
create index project_blockers_project_idx on worklogs.project_blockers (project_id, started_on desc);
create index project_blockers_ws_idx on worklogs.project_blockers (workspace_id);
create trigger project_blockers_touch before update on worklogs.project_blockers
  for each row execute function core.touch_updated_at();

alter table worklogs.project_blockers enable row level security;
grant select on worklogs.project_blockers to authenticated;
grant all on worklogs.project_blockers to service_role;
create policy project_blockers_read on worklogs.project_blockers for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
