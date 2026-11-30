-- Module: documents
-- Each project's OneDrive folder (/Aayama/<workspace>/<project>). File bytes and listings live in
-- OneDrive; this table only remembers which drive item is the project's root folder. The API checks
-- that every OneDrive item a request touches lies inside this folder.
create table documents.onedrive_folders (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid not null references core.projects(id) on delete cascade,
  drive_id text not null,
  item_id text not null,
  path text not null,
  web_url text,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id)
);
create index onedrive_folders_ws_idx on documents.onedrive_folders (workspace_id);
create trigger onedrive_folders_touch before update on documents.onedrive_folders
  for each row execute function core.touch_updated_at();

alter table documents.onedrive_folders enable row level security;
grant select on documents.onedrive_folders to authenticated;
grant all on documents.onedrive_folders to service_role;
create policy onedrive_folders_read on documents.onedrive_folders for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
