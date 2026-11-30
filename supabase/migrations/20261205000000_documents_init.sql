-- Module: documents
-- Folders and file metadata. File bytes live in the PRIVATE Supabase Storage bucket `documents`;
-- clients only ever see 5-minute signed URLs issued by the API.
create schema if not exists documents;

create table documents.folders (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  parent_id uuid references documents.folders(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (parent_id is distinct from id)
);
-- Folder names are unique (case-insensitively) among siblings; root folders share a sentinel parent.
create unique index folders_name_per_parent_idx on documents.folders
  (workspace_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create index folders_ws_idx on documents.folders (workspace_id);
create index folders_parent_idx on documents.folders (parent_id) where parent_id is not null;
create index folders_project_idx on documents.folders (project_id) where project_id is not null;
create trigger folders_touch before update on documents.folders for each row execute function core.touch_updated_at();

create table documents.documents (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  folder_id uuid references documents.folders(id) on delete set null,
  name text not null check (length(btrim(name)) between 1 and 255),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  storage_path text not null unique,
  status text not null default 'pending' check (status in ('pending', 'ready', 'failed')),
  scan_status text not null default 'skipped' check (scan_status in ('pending', 'clean', 'infected', 'skipped')),
  uploaded_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index documents_ws_idx on documents.documents (workspace_id, created_at desc) where deleted_at is null;
create index documents_folder_idx on documents.documents (folder_id) where deleted_at is null;
create index documents_project_idx on documents.documents (project_id) where project_id is not null;
create index documents_name_idx on documents.documents (workspace_id, lower(name));
create trigger documents_touch before update on documents.documents for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table documents.folders enable row level security;
alter table documents.documents enable row level security;
grant usage on schema documents to authenticated, service_role;
grant select on all tables in schema documents to authenticated;
grant all on all tables in schema documents to service_role;
create policy folders_read on documents.folders for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
create policy documents_read on documents.documents for select to authenticated
  using (deleted_at is null and core.can_read_entity(workspace_id, project_id));
