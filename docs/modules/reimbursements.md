# Reimbursements (`reimbursements`)

Expense claims with receipts and an approval flow. Organisation workspaces only; requires `money`.
Schema `reimbursements`; migration `20261213000000_reimbursements_init.sql`.

## Flow

`draft → submitted → approved | rejected → paid` (a rejected claim can be edited and resubmitted).

* **Submit** — claimant only. Notifies workspace managers (and project leads/owners for project claims).
* **Approve / reject** — `reimbursement.approve` (workspace manager; project lead+ for project claims).
  The claimant can never decide their own claim (403). Rejecting needs a note. The claimant is notified.
* **Pay** — `reimbursement.pay` (workspace manager; checked at workspace level, project roles don't grant it).
  Records one expense through `ctx.port("money").record_transaction(..., source_ref="reimbursement:<id>")`
  (idempotent), stores `transaction_id`, notifies the claimant.

## Visibility

A claim is visible when `core.can_read_entity(ws, project, viewer)` **and** the viewer is the claimant, or the claim is
no longer a draft and the viewer may approve it (workspace manager, or project lead/owner for project claims).
The same rule is the RLS policy via `reimbursements.can_see_claim(...)`.

## Table `claims`

claimant_id, title, amount_minor (bigint > 0), currency (char 3), category, spent_on, notes, project_id, status,
submitted_at, decided_by, decided_at, decision_note, paid_by, paid_at, transaction_id (money id, no FK),
receipt_path / receipt_name / receipt_mime.

## Permissions

| Capability | Rule |
|---|---|
| `reimbursement.read` | viewer |
| `reimbursement.create` | editor / project contributor |
| `reimbursement.approve` | workspace manager / project lead |
| `reimbursement.pay` | workspace manager |

## Routes (under `/api/v1/workspaces/{ws}`)

| Method | Path | Notes |
|---|---|---|
| GET | `/reimbursements/summary` | counts for the widget + workspace currency |
| GET | `/reimbursements/claims?scope=mine|approvals|payable|all&status&cursor` | visibility-filtered |
| POST | `/reimbursements/claims` | `{title, amount_minor, currency?, category, spent_on, notes, project_id?, submit?}`; Idempotency-Key |
| GET / PATCH / DELETE | `/reimbursements/claims/{id}` | PATCH while draft/rejected; DELETE drafts only (audited) |
| POST | `/reimbursements/claims/{id}/submit|approve|reject|pay` | approve/reject body `{note}` |
| POST | `/reimbursements/claims/{id}/receipt` | `{filename, mime_type, size_bytes}` → signed upload URL (bucket `receipts`, path `<ws>/reimbursements/<uuid>/<name>`) |
| GET | `/reimbursements/claims/{id}/receipt` | 5-minute signed download URL |

## Events

`reimbursement.submitted@1`, `reimbursement.approved@1`, `reimbursement.rejected@1`, `reimbursement.paid@1`:
`{reimbursement_id, claimant_id, status, amount_minor, currency, project_id, path: "reimbursements?claim=<id>"}`
(+ `decided_by` on decisions, `transaction_id` on paid). The claim title is deliberately **not** in the payload:
timeline entries for workspace-level rows are visible to every member, while claims are private.

## Frontend

Page `reimbursements` with tabs My claims / Approvals / To pay, new-claim dialog with receipt upload, claim detail
(`?claim=<id>`) with receipt preview link and actions. Widget `reimbursements.pending`.
