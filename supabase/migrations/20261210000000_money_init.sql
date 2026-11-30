-- Module: money
-- Accounts, categories, transactions and monthly budgets. Amounts are bigint minor units + char(3) currency.
create schema if not exists money;

create table money.accounts (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  kind text not null default 'cash' check (kind in ('cash','bank','card','wallet')),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  archived_at timestamptz,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index accounts_ws_idx on money.accounts (workspace_id);
create unique index accounts_ws_name_uq on money.accounts (workspace_id, lower(name));
create trigger accounts_touch before update on money.accounts for each row execute function core.touch_updated_at();

create table money.categories (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  kind text not null check (kind in ('income','expense')),
  color text not null default '#64748b',
  created_at timestamptz not null default now()
);
create unique index categories_ws_kind_name_uq on money.categories (workspace_id, kind, lower(name));

create table money.transactions (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  kind text not null check (kind in ('income','expense','transfer')),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  category text not null default '' check (char_length(category) <= 40),
  account_id uuid references money.accounts(id) on delete set null,
  to_account_id uuid references money.accounts(id) on delete set null,
  occurred_on date not null,
  note text not null default '' check (char_length(note) <= 500),
  source_ref text check (source_ref is null or char_length(source_ref) between 1 and 200),
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transactions_source_ref_uq unique (workspace_id, source_ref)
);
create index transactions_ws_date_idx on money.transactions (workspace_id, occurred_on desc, id desc);
create index transactions_ws_category_idx on money.transactions (workspace_id, category, occurred_on);
create index transactions_project_idx on money.transactions (project_id) where project_id is not null;
create trigger transactions_touch before update on money.transactions for each row execute function core.touch_updated_at();

create table money.budgets (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  category text not null check (char_length(category) between 1 and 40),
  period_month date not null check (extract(day from period_month) = 1),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  exceeded_at timestamptz,               -- set once when spending first crosses the budget (budget.exceeded@1)
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint budgets_ws_category_month_uq unique (workspace_id, category, period_month)
);
create trigger budgets_touch before update on money.budgets for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table money.accounts enable row level security;
alter table money.categories enable row level security;
alter table money.transactions enable row level security;
alter table money.budgets enable row level security;
grant usage on schema money to authenticated, service_role;
grant select on all tables in schema money to authenticated;
grant all on all tables in schema money to service_role;
create policy accounts_read on money.accounts for select to authenticated
  using (core.can_read_entity(workspace_id, null));
create policy categories_read on money.categories for select to authenticated
  using (core.can_read_entity(workspace_id, null));
create policy transactions_read on money.transactions for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
create policy budgets_read on money.budgets for select to authenticated
  using (core.can_read_entity(workspace_id, null));
