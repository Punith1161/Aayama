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
    ApplyRulesOut,
    CategoryCount,
    ClientEmail,
    Counts,
    Message,
    MessageCreate,
    MessagePage,
    MessageUpdate,
    Rule,
    RuleCreate,
    RuleUpdate,
)

APPLY_LIMIT = 5000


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


async def _routable(ctx: ModuleContext, cache: dict[uuid.UUID, bool], project_id: uuid.UUID) -> bool:
    """A rule may only link mail to a project the actor can still contribute to."""
    if project_id not in cache:
        cache[project_id] = (await repository.project_in_workspace(ctx.conn, ctx.workspace.id, project_id)
                             and await ctx.can("mail.update", project_id=project_id))
    return cache[project_id]


async def log_message(ctx: ModuleContext, body: MessageCreate) -> Message:
    await _check_project(ctx, body.project_id)
    if body.account_id is not None and not await repository.account_owned(ctx.conn, ctx.workspace.id, ctx.actor.id,
                                                                            body.account_id):
        raise NotFound("Mail account not found")
    values: dict[str, Any] = body.model_dump()
    values["from_address"] = _addr(body.from_address)
    values["to_addresses"] = [_addr(a) for a in body.to_addresses if a.strip()]
    rules = await repository.list_rules(ctx.conn, ctx.workspace.id, ctx.actor.id)
    rule = None
    if body.category is None:
        rule = domain.matching_rule(rules, values)
        values["category"] = str(rule["category"]) if rule else domain.DEFAULT_CATEGORY
    project_rule = None
    if "project_id" not in body.model_fields_set:          # not chosen (or explicitly "private") → rules route it
        candidate = domain.matching_project_rule(rules, values)
        if candidate is not None and await _routable(ctx, {}, candidate["project_id"]):
            project_rule = candidate
            values["project_id"] = candidate["project_id"]
    project_id = values["project_id"]
    mid = await repository.insert_message(ctx.conn, workspace_id=ctx.workspace.id, owner_id=ctx.actor.id,
                                          values=values)
    extra: dict[str, Any] = {"routed_by_rule": str(project_rule["id"])} if project_rule else {}
    await ctx.publish("mail.logged", domain.public_payload(
        mid, subject=body.subject, project_id=project_id, owner_id=ctx.actor.id, direction=body.direction,
        category=values["category"], **extra))
    if rule is not None:
        await ctx.publish("mail.categorised", domain.public_payload(
            mid, subject=body.subject, project_id=project_id, owner_id=ctx.actor.id, category=values["category"],
            previous=None, source="rule", rule_id=str(rule["id"])))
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


async def _rule_project(ctx: ModuleContext, project_id: uuid.UUID | None) -> None:
    if project_id is not None:
        await _check_project(ctx, project_id)
        await ctx.ensure("mail.update", project_id=project_id)   # contributor (or manager) in the target project


def _rule_text(contains: str) -> str:
    text = contains.strip()
    if not text:
        raise ValidationFailed("Enter the text to match")
    return text


async def create_rule(ctx: ModuleContext, body: RuleCreate) -> Rule:
    contains = _rule_text(body.contains)
    if body.category is None and body.project_id is None:
        raise ValidationFailed("Choose a category, a project, or both")
    await _rule_project(ctx, body.project_id)
    rid = await repository.insert_rule(ctx.conn, workspace_id=ctx.workspace.id, owner_id=ctx.actor.id,
                                       field=body.field, match_type=body.match_type, contains=contains,
                                       category=body.category, project_id=body.project_id, position=body.position)
    if body.project_id is not None:
        await ctx.audit("mailbox.rule_routes_project", "mail_rule", rid, {"project_id": str(body.project_id)})
    row = await repository.get_rule(ctx.conn, ctx.workspace.id, ctx.actor.id, rid)
    return Rule.model_validate(row)


async def update_rule(ctx: ModuleContext, rule_id: uuid.UUID, body: RuleUpdate) -> Rule:
    row = await repository.get_rule(ctx.conn, ctx.workspace.id, ctx.actor.id, rule_id)
    if row is None:
        raise NotFound("Rule not found")
    changes = body.model_dump(exclude_unset=True)
    for k in ("field", "match_type", "contains", "position"):      # these are never cleared
        if changes.get(k, ...) is None:
            changes.pop(k)
    merged = {**row, **changes}
    if merged["category"] is None and merged["project_id"] is None:
        raise ValidationFailed("Choose a category, a project, or both")
    if "project_id" in changes and changes["project_id"] != row["project_id"]:
        await _rule_project(ctx, changes["project_id"])
    await repository.update_rule(ctx.conn, rule_id, field=merged["field"], match_type=merged["match_type"],
                                 contains=_rule_text(str(merged["contains"])), category=merged["category"],
                                 project_id=merged["project_id"], position=merged["position"])
    return Rule.model_validate(await repository.get_rule(ctx.conn, ctx.workspace.id, ctx.actor.id, rule_id))


async def apply_rules(ctx: ModuleContext) -> ApplyRulesOut:
    """Re-run the actor's rules over their own messages: Inbox messages get a matching category, unlinked
    messages get a matching project. Messages already filed elsewhere or linked are left alone."""
    rules = await repository.list_rules(ctx.conn, ctx.workspace.id, ctx.actor.id)
    rows = await repository.owner_messages_for_rules(ctx.conn, ctx.workspace.id, ctx.actor.id, APPLY_LIMIT)
    cache: dict[uuid.UUID, bool] = {}
    categorised = linked = 0
    for r in rows:
        category, project_id = r["category"], r["project_id"]
        if category == domain.DEFAULT_CATEGORY:
            rule = domain.matching_rule(rules, r)
            if rule is not None and rule["category"] != category:
                category = str(rule["category"])
        prule = None
        if project_id is None:
            prule = domain.matching_project_rule(rules, r)
            if prule is not None and await _routable(ctx, cache, prule["project_id"]):
                project_id = prule["project_id"]
        if category == r["category"] and project_id == r["project_id"]:
            continue
        await repository.set_category_project(ctx.conn, r["id"], category=category, project_id=project_id)
        categorised += category != r["category"]
        if project_id != r["project_id"] and prule is not None:
            linked += 1
            # Newly filed to a project: it goes on the project timeline, as when a rule routes it on arrival.
            await ctx.publish("mail.logged", domain.public_payload(
                r["id"], subject=r["subject"], project_id=project_id, owner_id=ctx.actor.id,
                direction=r["direction"], category=category, routed_by_rule=str(prule["id"])))
    if linked or categorised:
        await ctx.audit("mailbox.rules_applied", "mail_rule", None,
                        {"scanned": len(rows), "categorised": categorised, "linked": linked})
    return ApplyRulesOut(scanned=len(rows), categorised=categorised, linked=linked)


async def client_emails(ctx: ModuleContext) -> list[ClientEmail]:
    """Client email addresses the actor can read (for one-click "route this client's mail" rules)."""
    port = ctx.port("clients")
    if port is None or not await ctx.module_enabled("clients") or not hasattr(port, "list_clients"):
        return []
    rows = await port.list_clients(ctx.conn, ctx.workspace.id, viewer_id=ctx.actor.id, limit=500)
    return [ClientEmail(client_id=r["id"], name=str(r.get("name") or ""), email=str(r["email"]).strip())
            for r in rows if str(r.get("email") or "").strip()]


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
