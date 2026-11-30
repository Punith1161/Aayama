"""Consumed events. Handlers are idempotent via source_ref (unique per workspace)."""

from __future__ import annotations

import logging
import uuid
from datetime import date

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import Event, ValidationFailed

from . import service

log = logging.getLogger("aayama.money")


async def on_invoice_paid(conn: AsyncConnection, ev: Event) -> None:
    """invoice.paid@1 {invoice_id, number, client_id, total_minor, currency, paid_on, project_id|null}
    → one income transaction (source_ref = invoice:<invoice_id>)."""
    p = ev.payload
    if ev.workspace_id is None or not p.get("invoice_id"):
        return
    total = p.get("total_minor")
    if isinstance(total, bool) or not isinstance(total, int) or total <= 0:
        log.warning("invoice.paid without a positive integer total", extra={"event": str(ev.id)})
        return
    try:
        paid_on = date.fromisoformat(str(p.get("paid_on"))) if p.get("paid_on") else ev.occurred_at.date()
    except ValueError:
        paid_on = ev.occurred_at.date()
    project_id = None
    if p.get("project_id"):
        try:
            project_id = uuid.UUID(str(p["project_id"]))
        except ValueError:
            project_id = None
    number = p.get("number")
    try:
        await service.record(
            conn, workspace_id=ev.workspace_id, actor_id=ev.actor_id, kind="income", amount_minor=total,
            currency=str(p.get("currency") or "INR"), category="Invoices", occurred_on=paid_on,
            note=f"Invoice {number} paid" if number else "Invoice paid", source_ref=f"invoice:{p['invoice_id']}",
            project_id=project_id, trace_id=ev.trace_id,
        )
    except ValidationFailed:
        log.warning("invoice.paid with invalid money fields ignored", extra={"event": str(ev.id)})
