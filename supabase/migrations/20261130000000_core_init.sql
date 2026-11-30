-- Module: core (shared kernel)
-- Creates the `core` schema: identity, organisations, workspaces, modules, projects,
-- links, outbox, audit, layouts, onboarding, notifications, feature flags.

create schema if not exists core;

-- ---------------------------------------------------------------------------
-- UUIDv7 (time-sortable) generator. Postgres < 18 has no native uuidv7().
-- ---------------------------------------------------------------------------
create or replace function core.uuid_v7() returns uuid
language plpgsql volatile as $$
declare
  ts_ms bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  b bytea := uuid_send(gen_random_uuid());   -- 16 random bytes, no extension needed
begin
  b := set_byte(b, 0, ((ts_ms >> 40) & 255)::int);
  b := set_byte(b, 1, ((ts_ms >> 32) & 255)::int);
  b := set_byte(b, 2, ((ts_ms >> 24) & 255)::int);
  b := set_byte(b, 3, ((ts_ms >> 16) & 255)::int);
  b := set_byte(b, 4, ((ts_ms >> 8) & 255)::int);
  b := set_byte(b, 5, (ts_ms & 255)::int);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);   -- version 7
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128);   -- RFC 4122 variant
  return encode(b, 'hex')::uuid;
end $$;

create or replace function core.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Users (profile; identity lives in auth.users)
-- ---------------------------------------------------------------------------
create table core.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  display_name text not null default '',
  avatar_url text,
  timezone text not null default 'Asia/Kolkata',
  currency char(3) not null default 'INR',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index users_email_key on core.users (lower(email));
create trigger users_touch before update on core.users for each row execute function core.touch_updated_at();

create or replace function core.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = core, public as $$
begin
  insert into core.users (id, email, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function core.handle_new_auth_user();

-- ---------------------------------------------------------------------------
-- Reserved slugs (shared by organisations and workspaces)
-- ---------------------------------------------------------------------------
create or replace function core.is_reserved_slug(s text) returns boolean
language sql immutable as $$
  select s = any (array['api','login','logout','join','settings','admin','static','today','account','new','onboarding','o','w','auth','help','_next'])
$$;

-- ---------------------------------------------------------------------------
-- Organisations
-- ---------------------------------------------------------------------------
create table core.organisations (
  id uuid primary key default core.uuid_v7(),
  name text not null check (char_length(name) between 1 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and not core.is_reserved_slug(slug)),
  logo_url text,
  owner_id uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create trigger organisations_touch before update on core.organisations for each row execute function core.touch_updated_at();

create table core.organisation_members (
  org_id uuid not null references core.organisations(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','member','guest')),
  joined_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index organisation_members_user_idx on core.organisation_members (user_id);
-- Exactly one owner per organisation.
create unique index organisation_single_owner on core.organisation_members (org_id) where role = 'owner';

create table core.join_codes (
  id uuid primary key default core.uuid_v7(),
  org_id uuid not null references core.organisations(id) on delete cascade,
  code_hash text not null unique,
  code_hint text not null,                       -- e.g. "CFO-••••-••F2", safe to display
  default_role text not null default 'member' check (default_role in ('admin','member','guest')),
  default_workspace_ids uuid[] not null default '{}',
  requires_approval boolean not null default false,
  max_uses integer check (max_uses is null or max_uses > 0),
  use_count integer not null default 0,
  expires_at timestamptz default (now() + interval '30 days'),
  revoked_at timestamptz,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now()
);
create index join_codes_org_idx on core.join_codes (org_id);

create table core.join_code_attempts (
  id bigint generated always as identity primary key,
  user_id uuid,
  ip inet,
  success boolean not null,
  created_at timestamptz not null default now()
);
create index join_code_attempts_user_idx on core.join_code_attempts (user_id, created_at desc);
create index join_code_attempts_ip_idx on core.join_code_attempts (ip, created_at desc);

create table core.join_requests (
  id uuid primary key default core.uuid_v7(),
  org_id uuid not null references core.organisations(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  join_code_id uuid references core.join_codes(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references core.users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index join_requests_one_pending on core.join_requests (org_id, user_id) where status = 'pending';

-- Email invitations (Step 6 of onboarding / member management). Accepted after sign-in
-- by an account whose email matches.
create table core.invitations (
  id uuid primary key default core.uuid_v7(),
  org_id uuid not null references core.organisations(id) on delete cascade,
  email text not null,
  role text not null default 'member' check (role in ('admin','member','guest')),
  workspace_ids uuid[] not null default '{}',
  invited_by uuid not null references core.users(id),
  accepted_at timestamptz,
  revoked_at timestamptz,
  expires_at timestamptz not null default (now() + interval '14 days'),
  created_at timestamptz not null default now()
);
create unique index invitations_open on core.invitations (org_id, lower(email)) where accepted_at is null and revoked_at is null;

-- ---------------------------------------------------------------------------
-- Workspaces
-- ---------------------------------------------------------------------------
create table core.workspaces (
  id uuid primary key default core.uuid_v7(),
  type text not null check (type in ('personal','organisation')),
  org_id uuid references core.organisations(id) on delete cascade,
  owner_id uuid not null references core.users(id),
  name text not null check (char_length(name) between 1 and 60),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and not core.is_reserved_slug(slug)),
  slug_changed boolean not null default false,   -- slug is editable once
  template text,                                  -- personal | office | freelance | other
  color text not null default '#6366f1',
  icon text not null default 'briefcase',
  description text not null default '',
  timezone text,
  currency char(3),
  archived_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workspace_type_org check ((type = 'personal' and org_id is null) or (type = 'organisation' and org_id is not null))
);
create index workspaces_org_idx on core.workspaces (org_id);
create index workspaces_owner_idx on core.workspaces (owner_id);
create trigger workspaces_touch before update on core.workspaces for each row execute function core.touch_updated_at();

create table core.workspace_members (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  role text not null check (role in ('manager','editor','viewer')),
  role_overridden boolean not null default false,
  added_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_members_user_idx on core.workspace_members (user_id);

create table core.workspace_modules (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  module_key text not null,
  enabled boolean not null default true,
  settings jsonb not null default '{}'::jsonb,
  installed_version text not null,
  installed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, module_key)
);
create trigger workspace_modules_touch before update on core.workspace_modules for each row execute function core.touch_updated_at();

create table core.module_change_requests (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  module_key text not null,
  enable boolean not null,
  requested_by uuid not null references core.users(id),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references core.users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Projects
-- ---------------------------------------------------------------------------
create table core.projects (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  owner_id uuid not null references core.users(id),
  name text not null check (char_length(name) between 1 and 120),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text not null default '',
  color text not null default '#0ea5e9',
  status text not null default 'planning' check (status in ('planning','active','on_hold','completed','archived')),
  start_date date,
  target_date date,
  client_id uuid,                    -- id in the clients module; no cross-schema FK by design
  budget_minor bigint check (budget_minor is null or budget_minor >= 0),
  budget_currency char(3),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, slug),
  constraint project_budget_currency check ((budget_minor is null) = (budget_currency is null)),
  constraint project_dates check (start_date is null or target_date is null or start_date <= target_date)
);
create trigger projects_touch before update on core.projects for each row execute function core.touch_updated_at();

create table core.project_members (
  project_id uuid not null references core.projects(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  role text not null check (role in ('owner','lead','contributor','viewer')),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index project_members_user_idx on core.project_members (user_id);
create unique index project_single_owner on core.project_members (project_id) where role = 'owner';

-- Invariant: projects.owner_id is a project member with role 'owner'.
-- Deferred so a project and its owner membership can be inserted in one transaction.
create or replace function core.check_project_owner() returns trigger
language plpgsql as $$
declare
  pid uuid;
begin
  if tg_table_name = 'projects' then pid := new.id; else pid := coalesce(new.project_id, old.project_id); end if;
  if exists (select 1 from core.projects p where p.id = pid)
     and not exists (
       select 1 from core.projects p join core.project_members m on m.project_id = p.id and m.user_id = p.owner_id and m.role = 'owner'
       where p.id = pid) then
    raise exception 'project % must have its owner as a member with role owner', pid using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger projects_owner_invariant after insert or update on core.projects
  deferrable initially deferred for each row execute function core.check_project_owner();
create constraint trigger project_members_owner_invariant after insert or update or delete on core.project_members
  deferrable initially deferred for each row execute function core.check_project_owner();

-- ---------------------------------------------------------------------------
-- Generic links between any two entities
-- ---------------------------------------------------------------------------
create table core.links (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  source_type text not null,
  source_id uuid not null,
  target_type text not null,
  target_id uuid not null,
  relation text not null check (relation in ('relates_to','blocks','derived_from','attached_to','scheduled_for')),
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  unique (workspace_id, source_type, source_id, target_type, target_id, relation),
  check (not (source_type = target_type and source_id = target_id))
);
create index links_source_idx on core.links (workspace_id, source_type, source_id);
create index links_target_idx on core.links (workspace_id, target_type, target_id);

-- ---------------------------------------------------------------------------
-- Transactional outbox + idempotent consumers
-- ---------------------------------------------------------------------------
create table core.outbox (
  id uuid primary key default core.uuid_v7(),
  type text not null,
  version integer not null default 1,
  occurred_at timestamptz not null default now(),
  workspace_id uuid,
  actor_id uuid,
  payload jsonb not null default '{}'::jsonb,
  trace_id text,
  published_at timestamptz,
  attempts integer not null default 0,
  last_error text,
  dead_lettered_at timestamptz
);
create index outbox_unpublished_idx on core.outbox (occurred_at) where published_at is null and dead_lettered_at is null;

create table core.processed_events (
  consumer text not null,
  event_id uuid not null,
  processed_at timestamptz not null default now(),
  primary key (consumer, event_id)
);

create or replace function core.notify_outbox() returns trigger
language plpgsql as $$
begin
  perform pg_notify('aayama_outbox', new.id::text);
  return null;
end $$;
create trigger outbox_notify after insert on core.outbox for each row execute function core.notify_outbox();

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------
create table core.audit_log (
  id uuid primary key default core.uuid_v7(),
  org_id uuid,
  workspace_id uuid,
  actor_id uuid,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  data jsonb not null default '{}'::jsonb,
  ip inet,
  created_at timestamptz not null default now()
);
create index audit_log_ws_idx on core.audit_log (workspace_id, created_at desc);
create index audit_log_org_idx on core.audit_log (org_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Slug history (old URLs 301 to new)
-- ---------------------------------------------------------------------------
create table core.slug_redirects (
  id uuid primary key default core.uuid_v7(),
  entity_type text not null check (entity_type in ('organisation','workspace','project','note')),
  parent_id uuid,                -- workspace id for project/note slugs; null for global slugs
  old_slug text not null,
  entity_id uuid not null,
  created_at timestamptz not null default now()
);
create unique index slug_redirects_lookup on core.slug_redirects (entity_type, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), old_slug);

-- ---------------------------------------------------------------------------
-- Personal views: dashboards, presets, nav
-- ---------------------------------------------------------------------------
create table core.dashboard_layouts (
  user_id uuid not null references core.users(id) on delete cascade,
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  schema_version integer not null default 1,
  layout jsonb not null,
  revision integer not null default 1,     -- used as the ETag
  updated_at timestamptz not null default now(),
  primary key (user_id, workspace_id)
);

create table core.dashboard_presets (
  id uuid primary key default core.uuid_v7(),
  user_id uuid not null references core.users(id) on delete cascade,
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  schema_version integer not null default 1,
  layout jsonb not null,
  created_at timestamptz not null default now(),
  unique (user_id, workspace_id, name)
);

create table core.user_nav_preferences (
  user_id uuid not null references core.users(id) on delete cascade,
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  order_keys text[] not null default '{}',
  hidden_keys text[] not null default '{}',
  pinned jsonb not null default '[]'::jsonb,
  collapsed boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, workspace_id)
);

create table core.onboarding_state (
  user_id uuid primary key references core.users(id) on delete cascade,
  step integer not null default 1,
  data jsonb not null default '{}'::jsonb,
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Notifications, feature flags, idempotency
-- ---------------------------------------------------------------------------
create table core.notifications (
  id uuid primary key default core.uuid_v7(),
  user_id uuid not null references core.users(id) on delete cascade,
  workspace_id uuid references core.workspaces(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on core.notifications (user_id, created_at desc);

create table core.feature_flags (
  key text primary key,
  description text not null default '',
  enabled_default boolean not null default false
);

create table core.feature_flag_overrides (
  flag_key text not null references core.feature_flags(key) on delete cascade,
  workspace_id uuid references core.workspaces(id) on delete cascade,
  user_id uuid references core.users(id) on delete cascade,
  enabled boolean not null,
  check (workspace_id is not null or user_id is not null)
);
create unique index feature_flag_overrides_key on core.feature_flag_overrides
  (flag_key, coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table core.idempotency_keys (
  user_id uuid not null,
  key text not null,
  method text not null,
  path text not null,
  request_hash text not null,
  response_status integer,
  response_body jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);
