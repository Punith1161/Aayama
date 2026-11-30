"""Use cases: authorise → validate (via ClientsPort) → repository → events → audit."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import date, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    Conflict,
    EntitySummary,
    ModuleContext,
    NotFound,
    ValidationFailed,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
    publish,
)

from . import domain, repository
from .schemas import (
    ClientOption,
    ClientRef,
    CurrencyTotals,
    Invoice,
    InvoiceCreate,
    InvoiceDetail,
    InvoicePage,
    InvoicePatch,
    Item,
    MarkPaid,
    Summary,
)


def etag(inv: Invoice) -> str:
    return etag_of(inv.id, inv.updated_at.isoformat(), inv.status)


def _clients(ctx: ModuleContext) -> Any:
    port = ctx.port("clients")
    if port is None:
        raise ValidationFailed("The Clients module is not installed")
    return port


async def _client_or_422(ctx: ModuleContext, client_id: uuid.UUID) -> dict[str, Any]:
    client = await _clients(ctx).get_client(ctx.conn, ctx.workspace.id, client_id)
    if client is None:
        raise ValidationFailed("Unknown client", errors=[{"loc": ["body", "client_id"], "msg": "Client not found"}])
    return dict(client)


async def _check_project(ctx: ModuleContext, project_id: uuid.UUID | None, capability: str) -> None:
    if project_id is None:
        return
    if not await repository.project_exists(ctx.conn, ctx.workspace.id, project_id):
        raise ValidationFailed("Unknown project", errors=[{"loc": ["body", "project_id"], "msg": "Project not found"}])
    await ctx.ensure(capability, project_id=project_id)


def _ref(raw: str) -> dict[str, Any]:
    try:
        return {"invoice_id": uuid.UUID(raw)}
    except ValueError:
        return {"number": raw}


async def _load(ctx: ModuleContext, ref: str, *, for_update: bool = False) -> dict[str, Any]:
    row = await repository.get_invoice(ctx.conn, ctx.workspace.id, viewer_id=ctx.actor.id, for_update=for_update,
                                       **_ref(ref))
    if row is None:
        raise NotFound("Invoice not found")
    await ctx.ensure("invoice.read", project_id=row["project_id"])
    return row


async def _detail(ctx: ModuleContext, row: dict[str, Any]) -> InvoiceDetail:
    client = await _clients(ctx).get_client(ctx.conn, ctx.workspace.id, row["client_id"])
    items = await repository.list_items(ctx.conn, row["id"])
    return InvoiceDetail(**row, client=ClientRef(**client) if client else None,
                         items=[Item.model_validate(i) for i in items],
                         allowed_transitions=sorted(domain.TRANSITIONS[row["status"]]))


async def _with_clients(ctx: ModuleContext, rows: list[dict[str, Any]]) -> list[Invoice]:
    clients = await _clients(ctx).get_clients(ctx.conn, ctx.workspace.id, [r["client_id"] for r in rows])
    out = []
    for r in rows:
        c = clients.get(r["client_id"])
        out.append(Invoice(**r, client=ClientRef(**c) if c else None))
    return out


# ------------------------------------------------------------------ reads
async def list_invoices(ctx: ModuleContext, *, statuses: list[str] | None, client_id: uuid.UUID | None,
                        project_id: uuid.UUID | None, limit: int | None, cursor: str | None) -> InvoicePage:
    await ctx.ensure("invoice.read", project_id=project_id)
    n = clamp_limit(limit, default=50, maximum=200)
    before = decode_cursor(cursor)
    rows = await repository.list_invoices(
        ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, statuses=statuses or None,
        client_id=client_id, project_id=project_id,
        before=(datetime.fromisoformat(before[0]), uuid.UUID(before[1])) if before and len(before) == 2 else None,
        limit=n + 1,
    )
    items = await _with_clients(ctx, rows[:n])
    nxt = encode_cursor(items[-1].created_at, items[-1].id) if len(rows) > n else None
    return InvoicePage(items=items, next_cursor=nxt)


async def summary(ctx: ModuleContext, attention_limit: int = 10) -> Summary:
    await ctx.ensure("invoice.read")
    today = await repository.workspace_today(ctx.conn, ctx.workspace.id)
    totals = await repository.totals_by_currency(ctx.conn, ctx.workspace.id, ctx.actor.id)
    rows = await repository.needing_attention(ctx.conn, ctx.workspace.id, ctx.actor.id, today,
                                              clamp_limit(attention_limit, default=10, maximum=50))
    return Summary(totals=[CurrencyTotals(**{**t, "currency": t["currency"].strip()}) for t in totals],
                   attention=await _with_clients(ctx, rows), today=today)


async def client_options(ctx: ModuleContext, q: str | None) -> list[ClientOption]:
    await ctx.ensure("invoice.create")
    rows = await _clients(ctx).list_clients(ctx.conn, ctx.workspace.id, viewer_id=ctx.actor.id, q=q, limit=200)
    return [ClientOption(**{k: r[k] for k in ("id", "name", "currency", "payment_terms_days")}) for r in rows]


async def project_of(ctx: ModuleContext, ref: str) -> uuid.UUID | None:
    """Project of an invoice the actor can see (for project-aware `ctx.ensure` in routes); 404 otherwise."""
    row = await repository.get_invoice(ctx.conn, ctx.workspace.id, viewer_id=ctx.actor.id, **_ref(ref))
    if row is None:
        raise NotFound("Invoice not found")
    pid = row["project_id"]
    return pid if isinstance(pid, uuid.UUID) or pid is None else uuid.UUID(str(pid))


async def get(ctx: ModuleContext, ref: str) -> InvoiceDetail:
    return await _detail(ctx, await _load(ctx, ref))


# ------------------------------------------------------------------ writes
async def create(ctx: ModuleContext, body: InvoiceCreate) -> InvoiceDetail:
    await ctx.ensure("invoice.create", project_id=body.project_id)
    await _check_project(ctx, body.project_id, "invoice.create")
    client = await _client_or_422(ctx, body.client_id)
    issue = body.issue_date or await repository.workspace_today(ctx.conn, ctx.workspace.id)
    due = body.due_date or domain.default_due_date(issue, int(client["payment_terms_days"]))
    if due < issue:
        raise ValidationFailed("The due date can't be before the issue date")
    lines, totals = domain.compute_lines([i.model_dump() for i in body.items])
    seq = await repository.allocate_number(ctx.conn, ctx.workspace.id, issue.year)
    number = domain.format_number(issue.year, seq)
    inv_id = await repository.insert_invoice(
        ctx.conn, workspace_id=ctx.workspace.id, number=number, client_id=body.client_id, project_id=body.project_id,
        issue_date=issue, due_date=due, currency=body.currency or client["currency"], notes=body.notes, totals=totals,
        created_by=ctx.actor.id,
    )
    await repository.replace_items(ctx.conn, ctx.workspace.id, inv_id, lines)
    row = await repository.get_invoice(ctx.conn, ctx.workspace.id, invoice_id=inv_id)
    assert row is not None
    await ctx.publish("invoice.created", domain.event_payload(row))
    return await _detail(ctx, row)


async def update(ctx: ModuleContext, ref: str, body: InvoicePatch,
                 check: Callable[[str], None] | None = None) -> InvoiceDetail:
    row = await _load(ctx, ref, for_update=True)
    await ctx.ensure("invoice.update", project_id=row["project_id"])
    if check is not None:
        check(etag(Invoice(**row)))
    if not domain.is_editable(row["status"]):
        raise Conflict(f"Only draft invoices can be edited; this one is {row['status']}")
    changes = body.model_dump(exclude_unset=True)
    items = changes.pop("items", None)
    for k in ("client_id", "issue_date", "due_date", "currency", "notes"):
        if k in changes and changes[k] is None:
            changes.pop(k)
    if "project_id" in changes and changes["project_id"] != row["project_id"]:
        await _check_project(ctx, changes["project_id"], "invoice.update")
    if "client_id" in changes:
        await _client_or_422(ctx, changes["client_id"])
    issue = changes.get("issue_date", row["issue_date"])
    due = changes.get("due_date", row["due_date"])
    if due < issue:
        raise ValidationFailed("The due date can't be before the issue date")
    if items is not None:
        lines, totals = domain.compute_lines(items)
        await repository.replace_items(ctx.conn, ctx.workspace.id, row["id"], lines)
        changes.update(subtotal_minor=totals.subtotal_minor, tax_minor=totals.tax_minor, total_minor=totals.total_minor)
    await repository.update_fields(ctx.conn, ctx.workspace.id, row["id"], changes)
    fresh = await repository.get_invoice(ctx.conn, ctx.workspace.id, invoice_id=row["id"])
    assert fresh is not None
    return await _detail(ctx, fresh)


async def transition(ctx: ModuleContext, ref: str, target: str, capability: str, *,
                     paid_on: date | None = None) -> InvoiceDetail:
    row = await _load(ctx, ref, for_update=True)
    await ctx.ensure(capability, project_id=row["project_id"])
    try:
        domain.ensure_transition(row["status"], target)
    except domain.TransitionError as exc:
        raise Conflict(str(exc)) from exc
    if target == "sent" and not await repository.list_items(ctx.conn, row["id"]):
        raise Conflict("Add at least one line item before sending")
    if target == "paid":
        paid_on = paid_on or await repository.workspace_today(ctx.conn, ctx.workspace.id)
        if paid_on < row["issue_date"]:
            raise ValidationFailed("The payment date can't be before the issue date")
    await repository.set_status(ctx.conn, ctx.workspace.id, row["id"], target, paid_on=paid_on)
    fresh = await repository.get_invoice(ctx.conn, ctx.workspace.id, invoice_id=row["id"])
    assert fresh is not None
    payload = domain.paid_payload(fresh) if target == "paid" else domain.event_payload(fresh)
    await ctx.publish(domain.STATUS_EVENTS[target], payload)
    if target == "void":
        await ctx.audit("invoice.voided", "invoice", row["id"], {"number": row["number"], "from": row["status"]})
    return await _detail(ctx, fresh)


async def send(ctx: ModuleContext, ref: str) -> InvoiceDetail:
    return await transition(ctx, ref, "sent", "invoice.send")


async def mark_paid(ctx: ModuleContext, ref: str, body: MarkPaid) -> InvoiceDetail:
    return await transition(ctx, ref, "paid", "invoice.mark_paid", paid_on=body.paid_on)


async def void(ctx: ModuleContext, ref: str) -> InvoiceDetail:
    return await transition(ctx, ref, "void", "invoice.update")


async def delete(ctx: ModuleContext, ref: str) -> None:
    row = await _load(ctx, ref, for_update=True)
    await ctx.ensure("invoice.delete", project_id=row["project_id"])
    if not domain.is_editable(row["status"]):
        raise Conflict("Only draft invoices can be deleted; void it instead")
    await repository.delete_invoice(ctx.conn, ctx.workspace.id, row["id"])
    await ctx.audit("invoice.deleted", "invoice", row["id"], {"number": row["number"]})


# ------------------------------------------------------------------ scheduled job
async def mark_overdue(conn: AsyncConnection) -> int:
    """invoices.mark_overdue: flip past-due `sent` invoices to `overdue`, one invoice.overdue@1 each."""
    rows = await repository.flip_overdue(conn)
    for r in rows:
        await publish(conn, "invoice.overdue", domain.event_payload(r), workspace_id=r["workspace_id"], actor_id=None)
    return len(rows)


# ------------------------------------------------------------------ registry hooks
def _summary(r: dict[str, Any]) -> EntitySummary:
    cur = str(r["currency"]).strip()
    return EntitySummary(type="invoice", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=r["number"],
                         subtitle=f"{domain.format_amount(int(r['total_minor']), cur)} · due {r['due_date']}",
                         path=domain.invoice_path(r["number"]), icon="receipt", status=r["status"])


async def resolve_invoices(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                           viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_invoices(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                          limit: int) -> list[EntitySummary]:
    q = q.strip()
    if not q:
        return []
    pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    return [_summary(r) for r in await repository.search(conn, workspace_ids, pattern, viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
