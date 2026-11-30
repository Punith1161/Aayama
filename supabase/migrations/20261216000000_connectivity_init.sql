-- Module: connectivity
-- Outside services connected to a workspace (Gmail, Hostinger Mail, OneDrive, ...).
-- Secrets (OAuth tokens, mail passwords) are encrypted by the API (Fernet) before they are stored.
-- RLS is enabled with NO policies and no grants for `authenticated`: these rows are server-only and
-- the browser only ever sees what the API chooses to return (never a secret).
create schema if not exists connectivity;

create table connectivity.connections (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
  status text not null default 'connected' check (status in ('connected', 'error')),
  account_email text,
  account_name text,
  secret text not null,                         -- Fernet token; never returned by the API
  scopes text[] not null default '{}',
  settings jsonb not null default '{}'::jsonb,  -- non-secret provider details (hosts, drive id, ...)
  token_expires_at timestamptz,
  last_verified_at timestamptz,
  last_error text,
  connected_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);
create trigger connections_touch before update on connectivity.connections
  for each row execute function core.touch_updated_at();

-- Short-lived OAuth state (CSRF + PKCE). Bound to the user and workspace that started the flow.
create table connectivity.oauth_states (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  provider text not null,
  state_hash text not null unique,              -- sha256 of the state sent to the provider
  code_verifier text not null,                  -- encrypted PKCE verifier
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index oauth_states_ws_idx on connectivity.oauth_states (workspace_id);
create index oauth_states_expiry_idx on connectivity.oauth_states (expires_at);

alter table connectivity.connections enable row level security;
alter table connectivity.oauth_states enable row level security;
grant usage on schema connectivity to service_role;
grant all on all tables in schema connectivity to service_role;
revoke all on all tables in schema connectivity from authenticated, anon;

-- Connectivity is a system module: enable it in every workspace that already exists.
-- (New workspaces get every system module when they are created.)
insert into core.workspace_modules (workspace_id, module_key, enabled, installed_version)
select w.id, 'connectivity', true, '1.0.0' from core.workspaces w
on conflict do nothing;
