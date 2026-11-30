-- Module: invoices
-- Numbered invoices with line items. client_id is a plain uuid (no FK): clients live in another module's
-- schema (§8.3 rule 3) and are validated through ClientsPort. project_id may reference core.projects.
create schema if not exists invoices;

-- Per-workspace, per-year number sequence (INV-<year>-<0001>), allocated with select … for update.
create table invoices.invoice_counters (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  year int not null check (year between 2000 and 9999),
  last_no int not null default 0 check (last_no >= 0),
  primary key (workspace_id, year)
);

create table invoices.invoices (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  number text not null,
  client_id uuid not null,
  project_id uuid references core.projects(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'sent', 'paid', 'overdue', 'void')),
  issue_date date not null,
  due_date date not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  subtotal_minor bigint not null default 0 check (subtotal_minor >= 0),
  tax_minor bigint not null default 0 check (tax_minor >= 0),
  total_minor bigint not null default 0,
  notes text not null default '',
  sent_at timestamptz,
  paid_on date,
  voided_at timestamptz,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint invoices_number_unique unique (workspace_id, number),
  constraint invoices_total_check check (total_minor = subtotal_minor + tax_minor),
  constraint invoices_due_check check (due_date >= issue_date),
  constraint invoices_paid_check check ((status = 'paid') = (paid_on is not null))
);
create index invoices_ws_status_idx on invoices.invoices (workspace_id, status, due_date);
create index invoices_ws_created_idx on invoices.invoices (workspace_id, created_at desc, id desc);
create index invoices_client_idx on invoices.invoices (workspace_id, client_id);
create index invoices_project_idx on invoices.invoices (project_id) where project_id is not null;
create index invoices_sent_due_idx on invoices.invoices (due_date) where status = 'sent';
create trigger invoices_touch before update on invoices.invoices for each row execute function core.touch_updated_at();

create table invoices.invoice_items (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  invoice_id uuid not null references invoices.invoices(id) on delete cascade,
  position int not null check (position >= 0),
  description text not null check (length(btrim(description)) between 1 and 1000),
  quantity numeric(12,3) not null check (quantity > 0),
  unit_price_minor bigint not null check (unit_price_minor >= 0),
  tax_rate_bp int not null default 0 check (tax_rate_bp between 0 and 10000),
  line_total_minor bigint not null check (line_total_minor >= 0),
  unique (invoice_id, position)
);
create index invoice_items_ws_idx on invoices.invoice_items (workspace_id);

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table invoices.invoice_counters enable row level security;
alter table invoices.invoices enable row level security;
alter table invoices.invoice_items enable row level security;
grant usage on schema invoices to authenticated, service_role;
grant select on invoices.invoices, invoices.invoice_items to authenticated;
grant all on all tables in schema invoices to service_role;
create policy invoices_read on invoices.invoices for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
create policy invoice_items_read on invoices.invoice_items for select to authenticated
  using (exists (select 1 from invoices.invoices i
                 where i.id = invoice_id and core.can_read_entity(i.workspace_id, i.project_id)));
