"""Reimbursement use cases: authorise → repository → port/events → notify/audit."""

from __future__ import annotations

import contextlib
import uuid
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    Conflict,
    Forbidden,
    ModuleContext,
    NotFound,
    StorageError,
    ValidationFailed,
    check_upload,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    get_storage,
    notify,
    object_path,
)

from . import domain, repository
from .schemas import (
    Claim,
    ClaimCreate,
    ClaimPage,
    ClaimUpdate,
    PendingSummary,
    Person,
    ReceiptLink,
    ReceiptUpload,
    ReceiptUploadRequest,
)


def claim_path(claim_id: uuid.UUID | str) -> str:
    return f"reimbursements?claim={claim_id}"


def _to_claim(r: dict[str, Any], *, actor_id: uuid.UUID, can_pay: bool) -> Claim:
    return Claim(
        id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"], project_name=r["project_name"],
        claimant=Person(id=r["claimant_id"], display_name=r["claimant_name"], avatar_url=r["claimant_avatar"]),
        title=r["title"], amount_minor=r["amount_minor"], currency=r["currency"].strip(), category=r["category"],
        spent_on=r["spent_on"], notes=r["notes"], status=r["status"], submitted_at=r["submitted_at"],
        decided_by=Person(id=r["decided_by"], display_name=r["decider_name"] or "",
                          avatar_url=r["decider_avatar"]) if r["decided_by"] else None,
        decided_at=r["decided_at"], decision_note=r["decision_note"], paid_at=r["paid_at"],
        transaction_id=r["transaction_id"], has_receipt=bool(r["receipt_path"]), receipt_name=r["receipt_name"],
        created_at=r["created_at"], updated_at=r["updated_at"],
        can_approve=bool(r["viewer_can_approve"]) and r["status"] == "submitted",
        can_pay=can_pay and r["status"] == "approved",
        can_edit=r["claimant_id"] == actor_id and r["status"] in domain.EDITABLE,
    )


def _event(r: dict[str, Any], status: str) -> dict[str, Any]:
    # No title on purpose: claim details are private to the claimant and approvers. Workspace-level
    # claims are also marked `_visible_to` the claimant so other members never see the entry.
    ev = {"reimbursement_id": str(r["id"]), "claimant_id": str(r["claimant_id"]), "status": status,
          "amount_minor": r["amount_minor"], "currency": r["currency"].strip(),
          "project_id": str(r["project_id"]) if r["project_id"] else None, "path": claim_path(r["id"])}
    if not r["project_id"]:
        ev["_visible_to"] = str(r["claimant_id"])
    return ev


async def _load(ctx: ModuleContext, claim_id: uuid.UUID, *, for_update: bool = False) -> dict[str, Any]:
    row = await repository.get_claim(ctx.conn, ctx.workspace.id, claim_id, ctx.actor.id, for_update=for_update)
    if row is None:
        raise NotFound("Claim not found")
    return row


async def _view(ctx: ModuleContext, claim_id: uuid.UUID) -> Claim:
    row = await _load(ctx, claim_id)
    return _to_claim(row, actor_id=ctx.actor.id, can_pay=await ctx.can("reimbursement.pay"))


def _transition(current: str, action: str) -> str:
    try:
        return domain.next_status(current, action)
    except domain.TransitionError as exc:
        raise Conflict(str(exc)) from exc


def _today(tz: str) -> Any:
    try:
        return datetime.now(ZoneInfo(tz or "UTC")).date()
    except (ZoneInfoNotFoundError, ValueError):
        return datetime.now(ZoneInfo("UTC")).date()


# ------------------------------------------------------------------ reads
async def list_claims(ctx: ModuleContext, *, scope: str, status: str | None, limit: int | None,
                      cursor: str | None) -> ClaimPage:
    await ctx.ensure("reimbursement.read")
    n = clamp_limit(limit, default=50, maximum=100)
    raw = decode_cursor(cursor)
    try:
        before = (datetime.fromisoformat(raw[0]), uuid.UUID(raw[1])) if raw else None
    except (ValueError, IndexError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_claims(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, scope=scope,
                                        status=status, before=before, limit=n + 1)
    can_pay = await ctx.can("reimbursement.pay")
    items = [_to_claim(r, actor_id=ctx.actor.id, can_pay=can_pay) for r in rows[:n]]
    nxt = encode_cursor(items[-1].created_at, items[-1].id) if len(rows) > n else None
    return ClaimPage(items=items, next_cursor=nxt)


async def get_claim(ctx: ModuleContext, claim_id: uuid.UUID) -> Claim:
    await ctx.ensure("reimbursement.read")
    return await _view(ctx, claim_id)


async def pending(ctx: ModuleContext) -> PendingSummary:
    await ctx.ensure("reimbursement.read")
    c = await repository.pending_counts(ctx.conn, ctx.workspace.id, ctx.actor.id)
    mine = next((t for t in c["totals"] if t["currency"].strip() == ctx.workspace.currency), None)
    return PendingSummary(awaiting_my_approval=c["awaiting_my_approval"],
                          awaiting_payment=c["awaiting_payment"] if await ctx.can("reimbursement.pay") else 0,
                          my_pending=c["my_pending"], my_pending_minor=mine["total"] if mine else 0,
                          currency=ctx.workspace.currency)


# ------------------------------------------------------------------ claimant actions
async def create_claim(ctx: ModuleContext, body: ClaimCreate) -> Claim:
    await ctx.ensure("reimbursement.create", project_id=body.project_id)
    if body.project_id and not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, body.project_id):
        raise ValidationFailed("Project not found in this workspace")
    cid = await repository.insert_claim(
        ctx.conn, workspace_id=ctx.workspace.id, project_id=body.project_id, claimant_id=ctx.actor.id,
        title=body.title.strip(), amount_minor=body.amount_minor, currency=body.currency or ctx.workspace.currency,
        category=body.category.strip(), spent_on=body.spent_on, notes=body.notes.strip(), submitted=body.submit,
    )
    if body.submit:
        await _after_submit(ctx, await _load(ctx, cid))
    return await _view(ctx, cid)


async def _after_submit(ctx: ModuleContext, row: dict[str, Any]) -> None:
    await ctx.publish("reimbursement.submitted", _event(row, "submitted"))
    for uid in await repository.approvers(ctx.conn, ctx.workspace.id, row["project_id"], ctx.actor.id):
        await notify(ctx.conn, user_id=uid, type="reimbursement.submitted", workspace_id=ctx.workspace.id,
                     title=f"{row['claimant_name']} submitted a claim for approval", body=row["title"],
                     link=f"/w/{ctx.workspace.slug}/{claim_path(row['id'])}")


def _own_editable(ctx: ModuleContext, row: dict[str, Any], allowed: frozenset[str], what: str) -> None:
    if row["claimant_id"] != ctx.actor.id:
        raise Forbidden(f"Only the claimant can {what} this claim")
    if row["status"] not in allowed:
        raise Conflict(f"A {row['status']} claim cannot be {what.rstrip('e')}ed")


async def update_claim(ctx: ModuleContext, claim_id: uuid.UUID, body: ClaimUpdate) -> Claim:
    row = await _load(ctx, claim_id, for_update=True)
    await ctx.ensure("reimbursement.create", project_id=row["project_id"])
    _own_editable(ctx, row, domain.EDITABLE, "change")
    changes = body.model_dump(exclude_unset=True)
    for required in ("title", "amount_minor", "currency", "spent_on"):
        if required in changes and changes[required] is None:
            raise ValidationFailed(f"{required} cannot be empty")
    for k in ("title", "category", "notes"):
        if k in changes:
            changes[k] = (changes[k] or "").strip()
    if changes.get("project_id") and changes["project_id"] != row["project_id"]:
        await ctx.ensure("reimbursement.create", project_id=changes["project_id"])
        if not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, changes["project_id"]):
            raise ValidationFailed("Project not found in this workspace")
    await repository.update_fields(ctx.conn, claim_id, changes)
    return await _view(ctx, claim_id)


async def submit_claim(ctx: ModuleContext, claim_id: uuid.UUID) -> Claim:
    row = await _load(ctx, claim_id, for_update=True)
    await ctx.ensure("reimbursement.create", project_id=row["project_id"])
    if row["claimant_id"] != ctx.actor.id:
        raise Forbidden("Only the claimant can submit this claim")
    _transition(row["status"], "submit")
    await repository.set_status(ctx.conn, claim_id, status="submitted", actor_id=ctx.actor.id)
    await _after_submit(ctx, row)
    return await _view(ctx, claim_id)


async def delete_claim(ctx: ModuleContext, claim_id: uuid.UUID) -> None:
    row = await _load(ctx, claim_id, for_update=True)
    await ctx.ensure("reimbursement.create", project_id=row["project_id"])
    _own_editable(ctx, row, domain.DELETABLE, "delete")
    await repository.delete_claim(ctx.conn, claim_id)
    if row["receipt_path"]:
        with contextlib.suppress(StorageError):  # an orphaned object is harmless; the row is gone
            await get_storage().delete(domain.receipt_bucket(), [row["receipt_path"]])
    await ctx.audit("reimbursement.deleted", "reimbursement", claim_id,
                    {"title": row["title"], "amount_minor": row["amount_minor"], "currency": row["currency"].strip()})


# ------------------------------------------------------------------ approver / payer actions
async def decide(ctx: ModuleContext, claim_id: uuid.UUID, action: str, note: str) -> Claim:
    row = await _load(ctx, claim_id, for_update=True)
    await ctx.ensure("reimbursement.approve", project_id=row["project_id"])
    if row["claimant_id"] == ctx.actor.id:
        raise Forbidden("You can't approve or reject your own claim")
    status = _transition(row["status"], action)
    if action == "reject" and not note.strip():
        raise ValidationFailed("Add a note so the claimant knows why it was rejected")
    await repository.set_status(ctx.conn, claim_id, status=status, actor_id=ctx.actor.id, note=note.strip())
    await ctx.publish(f"reimbursement.{status}", {**_event(row, status), "decided_by": str(ctx.actor.id)})
    await ctx.audit(f"reimbursement.{status}", "reimbursement", claim_id, {"note": note.strip()})
    verb = "approved" if status == "approved" else "rejected"
    await notify(ctx.conn, user_id=row["claimant_id"], type=f"reimbursement.{status}", workspace_id=ctx.workspace.id,
                 title=f"Your claim “{row['title']}” was {verb}", body=note.strip(),
                 link=f"/w/{ctx.workspace.slug}/{claim_path(claim_id)}")
    return await _view(ctx, claim_id)


async def pay(ctx: ModuleContext, claim_id: uuid.UUID) -> Claim:
    row = await _load(ctx, claim_id, for_update=True)
    # Paying is a workspace-level finance action (manager); project roles do not grant it.
    await ctx.ensure("reimbursement.pay")
    _transition(row["status"], "pay")
    money = ctx.port("money")
    if money is None or not await ctx.module_enabled("money"):
        raise Conflict("Enable the Money module to pay claims")
    tx_id = await money.record_transaction(
        ctx.conn, ctx.workspace.id, ctx.actor.id, "expense", row["amount_minor"], row["currency"].strip(),
        row["category"] or "Reimbursements", _today(ctx.workspace.timezone),
        f"Reimbursement: {row['title']} ({row['claimant_name']})", f"reimbursement:{claim_id}",
        project_id=row["project_id"],
    )
    await repository.set_status(ctx.conn, claim_id, status="paid", actor_id=ctx.actor.id, transaction_id=tx_id)
    await ctx.publish("reimbursement.paid", {**_event(row, "paid"), "transaction_id": str(tx_id)})
    await ctx.audit("reimbursement.paid", "reimbursement", claim_id, {"transaction_id": str(tx_id)})
    await notify(ctx.conn, user_id=row["claimant_id"], type="reimbursement.paid", workspace_id=ctx.workspace.id,
                 title=f"Your claim “{row['title']}” was paid", link=f"/w/{ctx.workspace.slug}/{claim_path(claim_id)}")
    return await _view(ctx, claim_id)


# ------------------------------------------------------------------ receipts (storage strategy)
async def receipt_upload(ctx: ModuleContext, claim_id: uuid.UUID, body: ReceiptUploadRequest) -> ReceiptUpload:
    row = await _load(ctx, claim_id, for_update=True)
    await ctx.ensure("reimbursement.create", project_id=row["project_id"])
    _own_editable(ctx, row, domain.RECEIPT_EDITABLE, "change")
    try:
        check_upload(body.mime_type, body.size_bytes)
    except StorageError as exc:
        raise ValidationFailed(str(exc)) from exc
    path = object_path(ctx.workspace.id, "reimbursements", body.filename)
    try:
        up = await get_storage().signed_upload(domain.receipt_bucket(), path)
    except StorageError as exc:
        raise Conflict("Receipt storage is unavailable right now") from exc
    await repository.update_fields(ctx.conn, claim_id, {"receipt_path": path, "receipt_name": body.filename,
                                                        "receipt_mime": body.mime_type})
    return ReceiptUpload(url=up.url, path=up.path, token=up.token, expires_in=up.expires_in)


async def receipt_link(ctx: ModuleContext, claim_id: uuid.UUID) -> ReceiptLink:
    await ctx.ensure("reimbursement.read")
    row = await _load(ctx, claim_id)
    if not row["receipt_path"]:
        raise NotFound("This claim has no receipt")
    try:
        url = await get_storage().signed_download(domain.receipt_bucket(), row["receipt_path"])
    except StorageError as exc:
        raise Conflict("Receipt storage is unavailable right now") from exc
    return ReceiptLink(url=url, filename=row["receipt_name"], mime_type=row["receipt_mime"])


# ------------------------------------------------------------------ lifecycle
async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor_id: uuid.UUID | None) -> None:
    paths = await repository.receipt_paths(conn, workspace_id)
    if paths:
        with contextlib.suppress(StorageError):
            await get_storage().delete(domain.receipt_bucket(), paths)
    await repository.purge(conn, workspace_id)
