"""Use cases: authorise → repository → events → audit."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    EntitySummary,
    ModuleContext,
    NotFound,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
)

from . import domain, repository
from .schemas import Client, ClientCreate, ClientDetail, ClientPage, ClientPatch, Contact, ContactIn, ContactPatch


def etag(c: Client) -> str:
    return etag_of(c.id, c.updated_at.isoformat(), c.contact_count)


async def _load(ctx: ModuleContext, client_id: uuid.UUID, *, for_update: bool = False) -> Client:
    row = await repository.get_client(ctx.conn, ctx.workspace.id, client_id, for_update=for_update)
    if row is None:
        raise NotFound("Client not found")
    return Client.model_validate(row)


async def _detail(ctx: ModuleContext, client_id: uuid.UUID) -> ClientDetail:
    c = await _load(ctx, client_id)
    contacts = await repository.list_contacts(ctx.conn, ctx.workspace.id, client_id)
    return ClientDetail(**c.model_dump(), contacts=[Contact.model_validate(r) for r in contacts])


def _event(c: Client, **extra: Any) -> dict[str, Any]:
    return {"client_id": str(c.id), "name": c.name, "email": c.email, "currency": c.currency,
            "path": domain.client_path(c.id), **extra}


async def list_clients(ctx: ModuleContext, *, q: str | None, include_archived: bool, limit: int | None,
                       cursor: str | None) -> ClientPage:
    await ctx.ensure("client.read")
    n = clamp_limit(limit, default=50, maximum=200)
    after = decode_cursor(cursor)
    rows = await repository.list_clients(
        ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, q=q, include_archived=include_archived,
        after=(after[0], uuid.UUID(after[1])) if after and len(after) == 2 else None, limit=n + 1,
    )
    items = [Client.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(items[-1].name.lower(), items[-1].id) if len(rows) > n else None
    return ClientPage(items=items, next_cursor=nxt)


async def recent(ctx: ModuleContext, limit: int) -> list[Client]:
    await ctx.ensure("client.read")
    rows = await repository.recent_clients(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id,
                                           limit=clamp_limit(limit, default=5, maximum=20))
    return [Client.model_validate(r) for r in rows]


async def get(ctx: ModuleContext, client_id: uuid.UUID) -> ClientDetail:
    await ctx.ensure("client.read")
    return await _detail(ctx, client_id)


async def create(ctx: ModuleContext, body: ClientCreate) -> ClientDetail:
    await ctx.ensure("client.create")
    data = body.model_dump(exclude={"contacts"})
    data["currency"] = data["currency"] or ctx.workspace.currency
    cid = await repository.insert_client(ctx.conn, workspace_id=ctx.workspace.id, created_by=ctx.actor.id, data=data)
    for contact in body.contacts:
        await repository.insert_contact(ctx.conn, ctx.workspace.id, cid, contact.model_dump())
    out = await _detail(ctx, cid)
    await ctx.publish("client.created", _event(out))
    return out


async def update(ctx: ModuleContext, client_id: uuid.UUID, body: ClientPatch,
                 check: Callable[[str], None] | None = None) -> ClientDetail:
    await ctx.ensure("client.update")
    current = await _load(ctx, client_id, for_update=True)
    if check is not None:
        check(etag(current))
    changes = body.model_dump(exclude_unset=True)
    archived = changes.pop("archived", None)
    for k in ("name", "company", "email", "phone", "billing_address", "tax_id", "currency", "notes",
              "payment_terms_days"):
        if k in changes and changes[k] is None:
            changes.pop(k)  # only default_rate_minor may be cleared to null
    await repository.update_client(ctx.conn, ctx.workspace.id, client_id, changes, archived)
    out = await _detail(ctx, client_id)
    fields = sorted([*changes.keys(), *(["archived"] if archived is not None else [])])
    if fields:
        await ctx.publish("client.updated", _event(out, changed=fields, archived=out.archived_at is not None))
    return out


async def delete(ctx: ModuleContext, client_id: uuid.UUID) -> None:
    await ctx.ensure("client.delete")
    c = await _load(ctx, client_id, for_update=True)
    await repository.delete_client(ctx.conn, ctx.workspace.id, client_id)
    await ctx.audit("client.deleted", "client", client_id, {"name": c.name})


async def add_contact(ctx: ModuleContext, client_id: uuid.UUID, body: ContactIn) -> Contact:
    await ctx.ensure("client.update")
    await _load(ctx, client_id, for_update=True)
    row = await repository.insert_contact(ctx.conn, ctx.workspace.id, client_id, body.model_dump())
    await repository.touch_client(ctx.conn, ctx.workspace.id, client_id)
    return Contact.model_validate(row)


async def update_contact(ctx: ModuleContext, client_id: uuid.UUID, contact_id: uuid.UUID,
                         body: ContactPatch) -> Contact:
    await ctx.ensure("client.update")
    changes = {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None}
    row = await repository.update_contact(ctx.conn, ctx.workspace.id, client_id, contact_id, changes)
    if row is None:
        raise NotFound("Contact not found")
    await repository.touch_client(ctx.conn, ctx.workspace.id, client_id)
    return Contact.model_validate(row)


async def delete_contact(ctx: ModuleContext, client_id: uuid.UUID, contact_id: uuid.UUID) -> None:
    await ctx.ensure("client.update")
    if not await repository.delete_contact(ctx.conn, ctx.workspace.id, client_id, contact_id):
        raise NotFound("Contact not found")
    await repository.touch_client(ctx.conn, ctx.workspace.id, client_id)


# ------------------------------------------------------------------ registry hooks
def _summary(r: dict[str, Any]) -> EntitySummary:
    return EntitySummary(type="client", id=r["id"], workspace_id=r["workspace_id"], title=r["name"],
                         subtitle=domain.subtitle(r["company"], r["email"]), path=domain.client_path(r["id"]),
                         icon="users", status="archived" if r["archived_at"] else "active")


async def resolve_clients(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                          viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_clients(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                         limit: int) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.search(conn, workspace_ids, q, viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
