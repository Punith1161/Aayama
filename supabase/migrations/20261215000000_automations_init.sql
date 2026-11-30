-- Module: automations
-- Declarative rules (trigger event + JSON predicate + registered action) and their run log.
create schema if not exists automations;

create table automations.rules (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  enabled boolean not null default true,
  trigger_type text not null,                         -- e.g. "task.completed@1"
  condition jsonb not null default '{}'::jsonb,       -- {"all": [...]} / {"any": [...]} / {"not": {...}} / leaf
  action_key text not null,                           -- registered action, e.g. "automations.notify"
  action_params jsonb not null default '{}'::jsonb,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index rules_trigger_idx on automations.rules (workspace_id, trigger_type) where enabled;
create index rules_ws_idx on automations.rules (workspace_id, created_at desc);
create trigger rules_touch before update on automations.rules for each row execute function core.touch_updated_at();

create table automations.rule_runs (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  rule_id uuid not null references automations.rules(id) on delete cascade,
  event_id uuid not null,
  event_type text not null,
  status text not null check (status in ('success', 'failed', 'skipped')),
  result jsonb not null default '{}'::jsonb,
  error text,
  ran_at timestamptz not null default now(),
  unique (rule_id, event_id)                          -- idempotency: one run per rule per event
);
create index rule_runs_ws_time_idx on automations.rule_runs (workspace_id, ran_at desc, id desc);
create index rule_runs_rule_time_idx on automations.rule_runs (rule_id, ran_at desc);

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table automations.rules enable row level security;
alter table automations.rule_runs enable row level security;
grant usage on schema automations to authenticated, service_role;
grant select on all tables in schema automations to authenticated;
grant all on all tables in schema automations to service_role;
create policy rules_read on automations.rules for select to authenticated
  using (core.can_read_entity(workspace_id, null));
create policy rule_runs_read on automations.rule_runs for select to authenticated
  using (core.can_read_entity(workspace_id, null));
