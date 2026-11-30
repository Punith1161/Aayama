-- Module: reimbursements
-- Expense claims: draft → submitted → approved/rejected → paid. Paying records an expense via the Money port.
create schema if not exists reimbursements;

create table reimbursements.claims (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  claimant_id uuid not null references core.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  category text not null default '' check (char_length(category) <= 40),
  spent_on date not null,
  notes text not null default '' check (char_length(notes) <= 2000),
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected','paid')),
  submitted_at timestamptz,
  decided_by uuid references core.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text not null default '' check (char_length(decision_note) <= 1000),
  paid_by uuid references core.users(id) on delete set null,
  paid_at timestamptz,
  transaction_id uuid,                    -- id in the money module; no cross-schema FK by design
  receipt_path text,
  receipt_name text,
  receipt_mime text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint claims_decision check ((status in ('approved','rejected','paid')) = (decided_at is not null)),
  constraint claims_paid check ((status = 'paid') = (paid_at is not null))
);
create index claims_ws_status_idx on reimbursements.claims (workspace_id, status, created_at desc);
create index claims_claimant_idx on reimbursements.claims (claimant_id, created_at desc);
create index claims_project_idx on reimbursements.claims (project_id) where project_id is not null;
create trigger claims_touch before update on reimbursements.claims for each row execute function core.touch_updated_at();

-- Who may see a claim: its claimant, or (once submitted) someone who may approve it —
-- workspace managers for workspace claims, project leads/owners (and managers) for project claims.
create or replace function reimbursements.can_see_claim(p_ws uuid, p_project uuid, p_claimant uuid, p_status text,
                                                       p_user uuid default auth.uid())
returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select core.can_read_entity(p_ws, p_project, p_user) and (
    p_claimant = p_user
    or (p_status <> 'draft' and (
      core.workspace_role(p_ws, p_user) = 'manager'
      or (p_project is not null and core.has_project_role(p_project, 'lead', p_user))
    ))
  )
$$;

alter table reimbursements.claims enable row level security;
grant usage on schema reimbursements to authenticated, service_role;
grant select on all tables in schema reimbursements to authenticated;
grant all on all tables in schema reimbursements to service_role;
grant execute on function reimbursements.can_see_claim(uuid, uuid, uuid, text, uuid) to authenticated, service_role;
create policy claims_read on reimbursements.claims for select to authenticated
  using (reimbursements.can_see_claim(workspace_id, project_id, claimant_id, status));
