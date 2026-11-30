# Money (`money`)

Income, spending, transfers and monthly budgets. Schema `money`; migration `20261210000000_money_init.sql`.

**Invariant:** every amount is a `bigint` in minor units (paise, cents) plus a `char(3)` ISO 4217 currency.
The API accepts amounts only as JSON integers (`StrictInt`): `4.5`, `"4.5"`, `"450"` and `true` are 422.
New transactions default to the workspace currency (`ctx.workspace.currency`, INR by default).

## Tables

| Table | Notes |
|---|---|
| `accounts` | name (unique per workspace), kind `cash|bank|card|wallet`, currency, archived_at. A `Cash` account is seeded on install. |
| `categories` | name, kind `income|expense`, color. Defaults seeded on install (Food, Groceries, Transport, …, Salary, Invoices, …). |
| `transactions` | kind `income|expense|transfer`, `amount_minor > 0`, currency, category (text), account_id, to_account_id (transfers), occurred_on, note, project_id, `source_ref` (unique per workspace, for idempotent imports), created_by. |
| `budgets` | category, period_month (first of month), amount_minor, currency, exceeded_at; unique (workspace, category, month). |

Visibility: workspace rows → workspace members; project rows → project members (`core.can_read_entity`).
Transfers are excluded from income/expense totals.

## Permissions

| Capability | Default |
|---|---|
| `money.read` | workspace viewer / project viewer |
| `money.create`, `money.update` | workspace editor / project contributor |
| `money.delete` | workspace editor / project lead |
| `budget.manage` | workspace editor |

## Routes (under `/api/v1/workspaces/{ws}`)

| Method | Path | Notes |
|---|---|---|
| GET | `/money/meta` | `{currency, today, categories, accounts}` |
| GET | `/money/transactions?month=YYYY-MM&category&kind&project_id&q&limit&cursor` | `{items (with running_net_minor), next_cursor, totals[] per currency}` |
| POST | `/money/transactions` | `Idempotency-Key` supported; 201 |
| GET / PATCH / DELETE | `/money/transactions/{id}` | `ETag` / `If-Match` on PATCH; DELETE is audited |
| POST / PATCH / DELETE | `/money/accounts[/{id}]` | account currency must match transaction currency |
| POST / DELETE | `/money/categories[/{id}]` | |
| GET | `/money/budgets?month=` | with `spent_minor`, `percent`, `over` |
| PUT | `/money/budgets` | upsert `{category, month, amount_minor, currency?}`; changing the amount re-arms `budget.exceeded` |
| DELETE | `/money/budgets/{id}` | audited |
| GET | `/money/summary?month=&months=6` | month totals, today's spending, spend by category, income/expense trend |
| GET | `/money/export?month=` | `{filename, content_type: "text/csv", content}` (JSON so the authenticated SPA can save it) |

## Port

```python
port = ctx.port("money")  # MoneyPort
tx_id = await port.record_transaction(conn, workspace_id, actor_id, kind, amount_minor, currency, category,
                                      occurred_on, note, source_ref, project_id=None)
```

Returns the transaction id. Idempotent on `source_ref` (e.g. `reimbursement:<id>`): a repeat returns the existing id
and emits nothing. Publishes `transaction.recorded@1` and runs the budget check. The caller authorises.

## Events

Emitted:

* `transaction.recorded@1` — `{transaction_id, title, amount_minor, currency, kind, category, occurred_on, project_id, source_ref, path: "money?tx=<id>"}`
* `budget.exceeded@1` — `{budget_id, title, category, period_month, amount_minor, spent_minor, currency, path}`; once per
  budget when spending first exceeds it (re-armed only when the budget amount/currency changes).

Consumed:

* `invoice.paid@1` `{invoice_id, number, client_id, total_minor, currency, paid_on, project_id|null}` → one income
  transaction, category `Invoices`, `source_ref = invoice:<invoice_id>` (idempotent).

## Linkables & search

`linkable:transaction` (path `money?tx=<id>`), search over note and category, both visibility-filtered.

## Frontend

Pages `money` (transactions with filters, totals and running net; add/edit dialog using `parseMoney`),
`money/budgets` (progress bars, over-budget warnings), `money/insights` (Recharts bar charts with table
alternative and aria labels). CSV export per month. Widgets `money.month_summary`, `money.budgets`, `money.recent`.
`Today`: today's spending. Quick capture: `₹450 lunch`, `450 groceries`, `+5000 salary` → “Expense ₹450.00 · Food · today”.
