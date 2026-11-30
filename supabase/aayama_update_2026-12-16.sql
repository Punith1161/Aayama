-- Aayama update: Connectivity, OneDrive project folders, Expense Tracker payment method.
-- For a Supabase project that ALREADY ran aayama_all.sql before these features existed.
-- Safe to run more than once (SQL editor → New query → paste → Run).
-- Same content as migrations 20261216000000 / 20261216000100 / 20261216000200, made idempotent.

begin;

-- ---------- connectivity ----------
create schema if not exists connectivity;

create table if not exists connectivity.connections (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
  status text not null default 'connected' check (status in ('connected', 'error')),
  account_email text,
  account_name text,
  secret text not null,
  scopes text[] not null default '{}',
  settings jsonb not null default '{}'::jsonb,
  token_expires_at timestamptz,
  last_verified_at timestamptz,
  last_error text,
  connected_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);
drop trigger if exists connections_touch on connectivity.connections;
create trigger connections_touch before update on connectivity.connections
  for each row execute function core.touch_updated_at();

create table if not exists connectivity.oauth_states (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  provider text not null,
  state_hash text not null unique,
  code_verifier text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists oauth_states_ws_idx on connectivity.oauth_states (workspace_id);
create index if not exists oauth_states_expiry_idx on connectivity.oauth_states (expires_at);

alter table connectivity.connections enable row level security;
alter table connectivity.oauth_states enable row level security;
grant usage on schema connectivity to service_role;
grant all on all tables in schema connectivity to service_role;
revoke all on all tables in schema connectivity from authenticated, anon;

insert into core.workspace_modules (workspace_id, module_key, enabled, installed_version)
select w.id, 'connectivity', true, '1.0.0' from core.workspaces w
on conflict do nothing;

-- ---------- documents: OneDrive project folders ----------
create table if not exists documents.onedrive_folders (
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
create index if not exists onedrive_folders_ws_idx on documents.onedrive_folders (workspace_id);
drop trigger if exists onedrive_folders_touch on documents.onedrive_folders;
create trigger onedrive_folders_touch before update on documents.onedrive_folders
  for each row execute function core.touch_updated_at();

alter table documents.onedrive_folders enable row level security;
grant select on documents.onedrive_folders to authenticated;
grant all on documents.onedrive_folders to service_role;
drop policy if exists onedrive_folders_read on documents.onedrive_folders;
create policy onedrive_folders_read on documents.onedrive_folders for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));

-- ---------- money: payment method ----------
alter table money.transactions
  add column if not exists payment_method text not null default 'other';
alter table money.transactions drop constraint if exists transactions_payment_method_chk;
alter table money.transactions
  add constraint transactions_payment_method_chk
  check (payment_method in ('cash','upi','debit_card','credit_card','net_banking','wallet','other'));
create index if not exists transactions_ws_kind_date_idx
  on money.transactions (workspace_id, kind, occurred_on);

commit;
