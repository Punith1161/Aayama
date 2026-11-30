-- Module: people
-- Contacts directory (contacts, not accounts). Organisation workspaces only.
create schema if not exists people;

create table people.people (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) between 1 and 200),
  email text check (email is null or length(email) <= 320),
  phone text not null default '',
  company text not null default '',
  title text not null default '',
  tags text[] not null default '{}',
  notes text not null default '',
  avatar_url text,
  linked_user_id uuid references core.users(id) on delete set null,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index people_ws_name_idx on people.people (workspace_id, lower(full_name), id);
create index people_ws_email_idx on people.people (workspace_id, lower(email)) where email is not null;
create index people_tags_idx on people.people using gin (tags);
create trigger people_touch before update on people.people for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table people.people enable row level security;
grant usage on schema people to authenticated, service_role;
grant select on all tables in schema people to authenticated;
grant all on all tables in schema people to service_role;
create policy people_read on people.people for select to authenticated
  using (core.can_read_entity(workspace_id, null));
