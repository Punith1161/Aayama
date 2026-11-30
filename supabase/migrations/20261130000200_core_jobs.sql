-- Module: core
-- Bookkeeping for module scheduled jobs (e.g. invoices.mark_overdue).
create table core.job_runs (
  job_key text primary key,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_result integer,
  last_error text
);
alter table core.job_runs enable row level security;
grant all on core.job_runs to service_role;
