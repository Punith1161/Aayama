-- Module: money
-- Payment method on transactions (Expense Tracker). Expand-only: existing rows default to 'other'.
alter table money.transactions
  add column if not exists payment_method text not null default 'other';

alter table money.transactions
  add constraint transactions_payment_method_chk
  check (payment_method in ('cash','upi','debit_card','credit_card','net_banking','wallet','other'));

-- Expense stats group by date and payment method within a date range.
create index if not exists transactions_ws_kind_date_idx
  on money.transactions (workspace_id, kind, occurred_on);
