# Invoices (`invoices`)

Numbered invoices with line items, a status machine and an overdue job. Category `money`, schema `invoices`,
migration range `20261212000000`, **requires `clients`**.

## Data

* `invoices.invoice_counters (workspace_id, year, last_no)` — per-workspace, per-year sequence. Numbers are
  `INV-<issue year>-<0001>`, allocated inside the create transaction with `select … for update`, unique per
  workspace (`unique (workspace_id, number)`). Numbers of deleted drafts are not reused.
* `invoices.invoices` — `client_id uuid` (**no foreign key**: clients live in another module's schema, §8.3 rule 3;
  validated through `ClientsPort`), `project_id → core.projects` (nullable, `on delete set null`), `status`
  (`draft|sent|paid|overdue|void`), `issue_date`, `due_date`, `currency char(3)`, `subtotal_minor`, `tax_minor`,
  `total_minor` (bigint; `total = subtotal + tax` enforced by a constraint), `notes`, `sent_at`, `paid_on`, `voided_at`.
* `invoices.invoice_items` — `position`, `description`, `quantity numeric(12,3)`, `unit_price_minor bigint`,
  `tax_rate_bp int` (basis points, 1800 = 18%), `line_total_minor bigint`.

RLS: `invoices`/`invoice_items` readable via `core.can_read_entity(workspace_id, project_id)`; counters are not
readable by `authenticated`. Writes only via the API.

## Money rules (`backend/domain.py`)

* `line_total = round_half_up(quantity × unit_price_minor)` (quantity has ≤ 3 decimals).
* `line_tax = round_half_up(line_total × tax_rate_bp / 10000)`, per line.
* `subtotal = Σ line_total`, `tax = Σ line_tax`, `total = subtotal + tax`. Always recomputed on the server; clients
  cannot send totals. The editor mirrors the same integer arithmetic for live totals.

## Status machine

```
draft → sent | void
sent → paid | overdue | void
overdue → paid | void
paid, void → (final)
```

Only drafts are editable or deletable (409 otherwise). An illegal transition is 409. Sending requires ≥ 1 line.
Defaults on create: `issue_date` = today in the workspace timezone, `due_date` = issue date + the client's
`payment_terms_days`, `currency` = the client's currency. Unknown client / project → 422.

## Permissions

| Capability | Default |
|---|---|
| `invoice.read` | workspace viewer / project viewer |
| `invoice.create`, `invoice.update` (incl. void) | workspace editor / project contributor |
| `invoice.delete` (drafts) | workspace editor / project lead |
| `invoice.send`, `invoice.mark_paid` | workspace editor |

Checks are project-aware: an invoice with a `project_id` is visible to that project's members.

## Routes (`/api/v1/workspaces/{ws}`)

| Method | Path | Notes |
|---|---|---|
| GET | `/invoices?status=&client_id=&project_id=&cursor=&limit=` | newest first; `status` repeatable |
| GET | `/invoices/summary?attention_limit=` | per-currency outstanding/overdue totals + invoices due today or earlier |
| GET | `/invoices/client-options` | client picker for the editor (via `ClientsPort.list_clients`) |
| POST | `/invoices` | `Idempotency-Key` supported |
| GET | `/invoices/{number-or-id}` | detail with items, client, `allowed_transitions`; `ETag` |
| PATCH | `/invoices/{ref}` | drafts only; `items` replaces the list in order; `If-Match` honoured |
| DELETE | `/invoices/{ref}` | drafts only; audited |
| POST | `/invoices/{ref}/send` · `/mark-paid` (`{paid_on?}`) · `/void` | transitions; void is audited |

## Events

Common payload (`invoice.created@1`, `invoice.sent@1`, `invoice.overdue@1`, `invoice.voided@1`):

```json
{"invoice_id": "…", "number": "INV-2026-0001", "client_id": "…", "total_minor": 2590, "currency": "INR",
 "project_id": null, "path": "invoices/INV-2026-0001"}
```

`invoice.paid@1` — consumed by Money; keys are **exactly**
`{invoice_id, number, client_id, total_minor, currency, paid_on, project_id}` (`paid_on` ISO date). It has no
`path`, so its timeline entry is not linked. Adding keys requires `invoice.paid@2`.

## Scheduled job

`invoices.mark_overdue` (every 60 min): for workspaces where Invoices is enabled, `sent` invoices with
`due_date < today` (workspace timezone) become `overdue`, and one `invoice.overdue@1` (actor `null`) is published
per invoice. Idempotent: a second run flips nothing. Run now: `python -m aayama_api.cli run-job invoices.mark_overdue`.

## Port — `ctx.port("invoices")`

`outstanding_for_client(conn, workspace_id, client_id) -> [{currency, outstanding_minor, overdue_minor}]`.

## Links, search, purge

`linkable:invoice` (path `invoices/<number>`), search by number and notes, `on_purge` deletes invoices, items and
counters. `timeline:source` — every event above becomes a timeline entry.

## Frontend

`/w/[ws]/invoices` list with status filter and outstanding/overdue totals; `/invoices/new` and
`/invoices/[number]/edit` editor (add/remove/reorder lines, `parseMoney` inputs, live totals);
`/invoices/[number]` detail/print view (print shows only the invoice sheet) with Send / Mark paid / Void / Delete
behind confirmation dialogs. Widgets `invoices.outstanding` and `invoices.overdue` poll the invoices API (60 s);
the dashboard never imports this module. `Today` lists invoices due today or overdue.
