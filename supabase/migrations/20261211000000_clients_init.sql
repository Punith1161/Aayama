-- Module: clients
-- Client records (who you bill) and their contact people. Workspace-scoped; no project scoping.
create schema if not exists clients;

create table clients.clients (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  company text not null default '',
  email text not null default '',
  phone text not null default '',
  billing_address text not null default '',
  tax_id text not null default '',
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  default_rate_minor bigint check (default_rate_minor is null or default_rate_minor >= 0),
  payment_terms_days int not null default 15 check (payment_terms_days between 0 and 365),
  notes text not null default '',
  archived_at timestamptz,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index clients_ws_name_idx on clients.clients (workspace_id, lower(name), id);
create index clients_ws_updated_idx on clients.clients (workspace_id, updated_at desc);
create trigger clients_touch before update on clients.clients for each row execute function core.touch_updated_at();

create table clients.client_contacts (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  client_id uuid not null references clients.clients(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  email text not null default '',
  phone text not null default '',
  role text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index client_contacts_client_idx on clients.client_contacts (client_id);
create index client_contacts_ws_idx on clients.client_contacts (workspace_id);
create trigger client_contacts_touch before update on clients.client_contacts
  for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table clients.clients enable row level security;
alter table clients.client_contacts enable row level security;
grant usage on schema clients to authenticated, service_role;
grant select on all tables in schema clients to authenticated;
grant all on all tables in schema clients to service_role;
create policy clients_read on clients.clients for select to authenticated
  using (core.can_read_entity(workspace_id, null));
create policy client_contacts_read on clients.client_contacts for select to authenticated
  using (core.can_read_entity(workspace_id, null));
