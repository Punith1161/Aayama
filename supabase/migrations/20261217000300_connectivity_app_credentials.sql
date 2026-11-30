-- Module: connectivity
-- Per-workspace OAuth app credentials (Google client id/secret, Microsoft client id/secret/tenant, ...),
-- entered by workspace managers in Settings -> Connectivity instead of server env vars.
-- `config` holds the non-secret values (client id, tenant); `secret` the Fernet-sealed secret values.
-- Neither is ever returned by the API (only "set / not set", the client id's last 4 characters, the tenant).
-- RLS is enabled with NO policies and no grants for `authenticated`: server-only rows.
create table if not exists connectivity.app_credentials (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
  config jsonb not null default '{}'::jsonb,
  secret text,                                  -- Fernet token; never returned by the API
  updated_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);
create trigger app_credentials_touch before update on connectivity.app_credentials
  for each row execute function core.touch_updated_at();

-- The redirect URI used to start a sign-in (the web origin it was started from, checked against
-- APP_BASE_URL / CORS_ORIGINS). The code exchange must send the same value. Null = APP_BASE_URL.
alter table connectivity.oauth_states add column if not exists redirect_uri text;

alter table connectivity.app_credentials enable row level security;
grant usage on schema connectivity to service_role;
grant all on all tables in schema connectivity to service_role;
revoke all on all tables in schema connectivity from authenticated, anon;
