-- Module: timeline
-- Activity entries projected from domain events (consumer of "*").
create schema if not exists timeline;

create table timeline.entries (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  event_id uuid not null unique,              -- idempotency: one entry per source event
  event_type text not null,
  entity_type text,
  entity_id uuid,
  actor_id uuid references core.users(id) on delete set null,
  summary text not null,
  icon text not null default 'activity',
  path text,
  data jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null
);
create index entries_ws_time_idx on timeline.entries (workspace_id, occurred_at desc, id desc);
create index entries_entity_idx on timeline.entries (workspace_id, entity_type, entity_id);
create index entries_project_idx on timeline.entries (project_id, occurred_at desc) where project_id is not null;

alter table timeline.entries enable row level security;
grant usage on schema timeline to authenticated, service_role;
grant select on all tables in schema timeline to authenticated;
grant all on all tables in schema timeline to service_role;
create policy entries_read on timeline.entries for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
