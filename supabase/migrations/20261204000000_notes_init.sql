-- Module: notes
-- Rich-text notes stored as TipTap JSON (validated by the API; never raw HTML), tags and per-user favourites.
create schema if not exists notes;

create table notes.notes (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  title text not null default '' check (length(title) <= 200),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 64),
  content jsonb not null default '{"type": "doc", "content": []}'::jsonb,
  plain_text text not null default '',
  search tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', plain_text), 'B')
  ) stored,
  created_by uuid not null references core.users(id),
  updated_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint notes_slug_per_workspace unique (workspace_id, slug)
);
create index notes_ws_updated_idx on notes.notes (workspace_id, updated_at desc, id desc);
create index notes_project_idx on notes.notes (project_id, updated_at desc) where project_id is not null;
create index notes_search_idx on notes.notes using gin (search);
create trigger notes_touch before update on notes.notes
  for each row execute function core.touch_updated_at();

create table notes.note_tags (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  note_id uuid not null references notes.notes(id) on delete cascade,
  tag text not null check (length(tag) between 1 and 40),
  primary key (note_id, tag)
);
create index note_tags_ws_tag_idx on notes.note_tags (workspace_id, tag);

create table notes.note_favourites (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  note_id uuid not null references notes.notes(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, note_id)
);
create index note_favourites_note_idx on notes.note_favourites (note_id);
create index note_favourites_ws_idx on notes.note_favourites (workspace_id, user_id);

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table notes.notes enable row level security;
alter table notes.note_tags enable row level security;
alter table notes.note_favourites enable row level security;
grant usage on schema notes to authenticated, service_role;
grant select on all tables in schema notes to authenticated;
grant all on all tables in schema notes to service_role;
create policy notes_read on notes.notes for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
create policy note_tags_read on notes.note_tags for select to authenticated
  using (exists (select 1 from notes.notes n where n.id = note_id and core.can_read_entity(n.workspace_id, n.project_id)));
-- Favourites are personal: each user sees only their own.
create policy note_favourites_read on notes.note_favourites for select to authenticated
  using (user_id = auth.uid()
         and exists (select 1 from notes.notes n where n.id = note_id and core.can_read_entity(n.workspace_id, n.project_id)));
