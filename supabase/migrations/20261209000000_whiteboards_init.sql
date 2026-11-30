-- Module: whiteboards
-- tldraw boards: the store snapshot is kept as jsonb with an optimistic-concurrency revision.
create schema if not exists whiteboards;

create table whiteboards.boards (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  snapshot jsonb not null default '{}'::jsonb,        -- tldraw store snapshot (capped at ~5 MB by the API)
  revision integer not null default 1,                -- ETag / If-Match for snapshot saves
  thumbnail_svg text,
  last_event_at timestamptz,                          -- throttles whiteboard.updated@1 (≤ 1 per 10 min)
  created_by uuid not null references core.users(id),
  updated_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index boards_ws_idx on whiteboards.boards (workspace_id, updated_at desc, id desc);
create index boards_project_idx on whiteboards.boards (project_id) where project_id is not null;
create index boards_title_idx on whiteboards.boards (workspace_id, lower(title));
create trigger boards_touch before update on whiteboards.boards for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table whiteboards.boards enable row level security;
grant usage on schema whiteboards to authenticated, service_role;
grant select on all tables in schema whiteboards to authenticated;
grant all on all tables in schema whiteboards to service_role;
create policy boards_read on whiteboards.boards for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
