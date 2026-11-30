"""Use cases: authorise → rules → repository → events → audit."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    Conflict,
    EntitySummary,
    Forbidden,
    ModuleContext,
    NotFound,
    ValidationFailed,
    clamp_limit,
    decode_cursor,
    encode_cursor,
)

from . import domain, repository
from .schemas import (
    Account,
    AccountCreate,
    CategoryCount,
    Counts,
    Message,
    MessageCreate,
    MessagePage,
    MessageUpdate,
    Rule,
    RuleCreate,
    RuleUpdate,
)


def _addr(a: str) -> str:
    a = a.strip()
    if not domain.valid_address(a):
        raise ValidationFailed(f"“{a}” is not a valid email address")
    return a


async def _check_project(ctx: ModuleContext, project_id: uuid.UUID | None) -> None:
    if project_id is not None and not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, project_id):
        raise NotFound("Project not found")


async def _visible(ctx: ModuleContext, mail_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get_message(ctx.conn, ctx.workspace.id, mail_id, ctx.actor.id)
    if row is None:
        raise NotFound("Message not found")
    return row


async def _own(ctx: ModuleContext, mail_id: uuid.UUID) -> dict[str, Any]:
    """Only the owner changes a message; project members who can read it get 403, everyone else 404."""
    row = await _visible(ctx, mail_id)
    if row["owner_id"] != ctx.actor.id:
        raise Forbidden("Only the person who logged this message can change it")
    return row


# --------------------------------------------------------------------------- messages
async def list_messages(ctx: ModuleContext, *, project_id: uuid.UUID | None, category: str | None,
                        unread: bool | None, q: str | None, cursor: str | None, limit: int | None) -> MessagePage:
    await _check_project(ctx, project_id)
    n = clamp_limit(limit, default=50, maximum=100)
    before = decode_cursor(cursor)
    try:
        before_key = (datetime.fromisoformat(before[0]), uuid.UUID(before[1])) if before else None
    except (IndexError, ValueError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_messages(
        ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, project_id=project_id, category=category,
        unread=unread, q=(q or "").strip() or None, before=before_key, limit=n + 1,
    )
    items = [Message.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(items[-1].received_at, items[-1].id) if len(rows) > n else None
    return MessagePage(items=items, next_cursor=nxt)


async def counts(ctx: ModuleContext) -> Counts:
    rows = {r["category"]: r for r in await repository.counts(ctx.conn, workspace_id=ctx.workspace.id,
                                                               viewer_id=ctx.actor.id)}
    cats = [CategoryCount(category=c, total=rows.get(c, {}).get("total", 0),  # type: ignore[arg-type]
                          unread=rows.get(c, {}).get("unread", 0)) for c in domain.CATEGORIES]
    return Counts(categories=cats, unread=sum(c.unread for c in cats if c.category != "archived"))


async def get_message(ctx: ModuleContext, mail_id: uuid.UUID) -> Message:
    return Message.model_validate(await _visible(ctx, mail_id))


async def log_message(ctx: ModuleContext, body: MessageCreate) -> Message:
    await _check_project(ctx, body.project_id)
    if body.account_id is not None and not await repository.account_owned(ctx.conn, ctx.workspace.id, ctx.actor.id,
                                                                            body.account_id):
        raise NotFound("Mail account not found")
    values: dict[str, Any] = body.model_dump()
    values["from_address"] = _addr(body.from_address)
    values["to_addresses"] = [_addr(a) for a in body.to_addresses if a.strip()]
    rule = None
    if body.category is None:
        rule = domain.matching_rule(await repository.list_rules(ctx.conn, ctx.workspace.id, ctx.actor.id), values)
        values["category"] = str(rule["category"]) if rule else domain.DEFAULT_CATEGORY
    mid = await repository.insert_message(ctx.conn, workspace_id=ctx.workspace.id, owner_id=ctx.actor.id,
                                          values=values)
    await ctx.publish("mail.logged", domain.public_payload(
        mid, subject=body.subject, project_id=body.project_id, owner_id=ctx.actor.id, direction=body.direction, category=values["category"]))
    if rule is not None:
        await ctx.publish("mail.categorised", domain.public_payload(
            mid, subject=body.subject, project_id=body.project_id, owner_id=ctx.actor.id, category=values["category"], previous=None,
            source="rule", rule_id=str(rule["id"])))
    return Message.model_validate(await _visible(ctx, mid))


async def update_message(ctx: ModuleContext, mail_id: uuid.UUID, body: MessageUpdate) -> Message:
    row = await _own(ctx, mail_id)
    category = body.category or row["category"]
    is_read = row["is_read"] if body.is_read is None else body.is_read
    project_id = row["project_id"]
    if "project_id" in body.model_fields_set and body.project_id != row["project_id"]:
        if row["project_id"] is not None:
            await ctx.ensure("mail.update", project_id=row["project_id"])
        if body.project_id is not None:
            await _check_project(ctx, body.project_id)
            await ctx.ensure("mail.update", project_id=body.project_id)   # contributor in the target project
        project_id = body.project_id
        await ctx.audit("mailbox.project_linked" if project_id else "mailbox.project_unlinked", "mail", mail_id,
                        {"project_id": str(project_id or row["project_id"])})
    await repository.update_message(ctx.conn, mail_id, category=category, is_read=is_read, project_id=project_id)
    if category != row["category"]:
        await ctx.publish("mail.categorised", domain.public_payload(
            mail_id, subject=row["subject"], project_id=project_id, owner_id=ctx.actor.id, category=category, previous=row["category"],
            source="manual"))
    return Message.model_validate(await _visible(ctx, mail_id))


async def delete_message(ctx: ModuleContext, mail_id: uuid.UUID) -> None:
    row = await _own(ctx, mail_id)
    await repository.delete_message(ctx.conn, mail_id)
    await ctx.audit("mailbox.deleted", "mail", mail_id, {"project_id": str(row["project_id"]) if row["project_id"] else None})


# --------------------------------------------------------------------------- rules
async def list_rules(ctx: ModuleContext) -> list[Rule]:
    return [Rule.model_validate(r) for r in await repository.list_rules(ctx.conn, ctx.workspace.id, ctx.actor.id)]


async def create_rule(ctx: ModuleContext, body: RuleCreate) -> Rule:
    contains = body.contains.strip()
    if not contains:
        raise ValidationFailed("Enter the text to match")
    rid = await repository.insert_rule(ctx.conn, workspace_id=ctx.workspace.id, owner_id=ctx.actor.id,
                                       field=body.field, contains=contains, category=body.category,
                                       position=body.position)
    row = await repository.get_rule(ctx.conn, ctx.workspace.id, ctx.actor.id, rid)
    return Rule.model_validate(row)


async def update_rule(ctx: ModuleContext, rule_id: uuid.UUID, body: RuleUpdate) -> Rule:
    row = await repository.get_rule(ctx.conn, ctx.workspace.id, ctx.actor.id, rule_id)
    if row is None:
        raise NotFound("Rule not found")
    merged = {**row, **body.model_dump(exclude_unset=True, exclude_none=True)}
    if not str(merged["contains"]).strip():
        raise ValidationFailed("Enter the text to match")
    await repository.update_rule(ctx.conn, rule_id, field=merged["field"], contains=str(merged["contains"]).strip(),
                                 category=merged["category"], position=merged["position"])
    return Rule.model_validate(await repository.get_rule(ctx.conn, ctx.workspace.id, ctx.actor.id, rule_id))


async def delete_rule(ctx: ModuleContext, rule_id: uuid.UUID) -> None:
    if await repository.get_rule(ctx.conn, ctx.workspace.id, ctx.actor.id, rule_id) is None:
        raise NotFound("Rule not found")
    await repository.delete_rule(ctx.conn, rule_id)


# --------------------------------------------------------------------------- accounts (manual labels for now)
async def list_accounts(ctx: ModuleContext) -> list[Account]:
    return [Account.model_validate(r) for r in await repository.list_accounts(ctx.conn, ctx.workspace.id, ctx.actor.id)]


async def create_account(ctx: ModuleContext, body: AccountCreate) -> Account:
    address = _addr(body.address)
    if any(a["address"].lower() == address.lower() for a in await repository.list_accounts(
            ctx.conn, ctx.workspace.id, ctx.actor.id)):
        raise Conflict("You already added that address")
    row = await repository.insert_account(ctx.conn, workspace_id=ctx.workspace.id, owner_id=ctx.actor.id,
                                          label=body.label.strip(), address=address)
    return Account.model_validate(row)


async def delete_account(ctx: ModuleContext, account_id: uuid.UUID) -> None:
    if not await repository.delete_account(ctx.conn, ctx.workspace.id, ctx.actor.id, account_id):
        raise NotFound("Mail account not found")


# --------------------------------------------------------------------------- links, search, purge
def _summary(r: dict[str, Any]) -> EntitySummary:
    return EntitySummary(type="mail", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=r["subject"] or "(no subject)", subtitle=r["from_address"],
                         path=domain.mail_path(r["id"]), icon="mail", status=r["category"])


async def resolve_mail(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                       viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_mail(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                      limit: int) -> list[EntitySummary]:
    if not q.strip():
        return []
    return [_summary(r) for r in await repository.search(conn, workspace_ids, q.strip(), viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
