"""The only place clients SQL lives."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one

from .domain import contains_pattern

_COLS = """c.id, c.workspace_id, c.name, c.company, c.email, c.phone, c.billing_address, c.tax_id, c.currency,
           c.default_rate_minor, c.payment_terms_days, c.notes, c.archived_at, c.created_by, c.created_at,
           c.updated_at, (select count(*) from clients.client_contacts k where k.client_id = c.id) as contact_count"""

# Columns a PATCH may set (archived handled separately).
UPDATABLE = ("name", "company", "email", "phone", "billing_address", "tax_id", "currency", "default_rate_minor",
             "payment_terms_days", "notes")


async def list_clients(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, q: str | None,
                       include_archived: bool, after: tuple[str, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS} from clients.clients c
            where c.workspace_id = :w and core.can_read_entity(c.workspace_id, null, :v)
              and (cast(:inc as boolean) or c.archived_at is null)
              and (cast(:pat as text) is null or c.name ilike :pat or c.company ilike :pat or c.email ilike :pat)
              and (cast(:an as text) is null or (lower(c.name), c.id) > (cast(:an as text), cast(:ai as uuid)))
            order by lower(c.name), c.id limit :n""",
        w=workspace_id, v=viewer_id, inc=include_archived, pat=contains_pattern(q),
        an=after[0] if after else None, ai=after[1] if after else None, n=limit,
    )


async def recent_clients(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                         limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS} from clients.clients c
            where c.workspace_id = :w and c.archived_at is null and core.can_read_entity(c.workspace_id, null, :v)
            order by c.updated_at desc, c.id desc limit :n""",
        w=workspace_id, v=viewer_id, n=limit,
    )


async def port_list(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID | None, q: str | None,
                    include_archived: bool, limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select c.id, c.name, c.email, c.currency, c.payment_terms_days, c.billing_address from clients.clients c
           where c.workspace_id = :w
             and (cast(:v as uuid) is null or core.can_read_entity(c.workspace_id, null, cast(:v as uuid)))
             and (cast(:inc as boolean) or c.archived_at is null)
             and (cast(:pat as text) is null or c.name ilike :pat or c.company ilike :pat or c.email ilike :pat)
           order by lower(c.name), c.id limit :n""",
        w=workspace_id, v=viewer_id, inc=include_archived, pat=contains_pattern(q), n=limit,
    )


async def port_get_many(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID]) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select c.id, c.name, c.email, c.currency, c.payment_terms_days, c.billing_address from clients.clients c
           where c.workspace_id = :w and c.id = any(:ids)""",
        w=workspace_id, ids=ids,
    )


async def get_client(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID,
                     *, for_update: bool = False) -> dict[str, Any] | None:
    lock = " for update of c" if for_update else ""
    return await fetch_one(
        conn, f"select {_COLS} from clients.clients c where c.workspace_id = :w and c.id = :i{lock}",
        w=workspace_id, i=client_id,
    )


async def insert_client(conn: AsyncConnection, *, workspace_id: uuid.UUID, created_by: uuid.UUID,
                        data: dict[str, Any]) -> uuid.UUID:
    row = await fetch_one(
        conn,
        """insert into clients.clients (workspace_id, name, company, email, phone, billing_address, tax_id, currency,
             default_rate_minor, payment_terms_days, notes, created_by)
           values (:w, :name, :company, :email, :phone, :billing_address, :tax_id, :currency, :default_rate_minor,
             :payment_terms_days, :notes, :u)
           returning id""",
        w=workspace_id, u=created_by, **data,
    )
    assert row is not None
    return uuid.UUID(str(row["id"]))


async def update_client(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID,
                        changes: dict[str, Any], archived: bool | None) -> None:
    sets = [f"{k} = :{k}" for k in changes if k in UPDATABLE]
    if archived is not None:
        sets.append("archived_at = case when :arch then coalesce(archived_at, now()) else null end")
    if not sets:
        return
    params = {k: v for k, v in changes.items() if k in UPDATABLE}
    if archived is not None:
        params["arch"] = archived
    await execute(conn, f"update clients.clients set {', '.join(sets)} where workspace_id = :w and id = :i",
                  w=workspace_id, i=client_id, **params)


async def delete_client(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID) -> int:
    return await execute(conn, "delete from clients.clients where workspace_id = :w and id = :i",
                         w=workspace_id, i=client_id)


# ------------------------------------------------------------------ contacts
async def list_contacts(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select id, client_id, name, email, phone, role, created_at from clients.client_contacts
           where workspace_id = :w and client_id = :c order by created_at, id""",
        w=workspace_id, c=client_id,
    )


async def insert_contact(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID,
                         data: dict[str, Any]) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into clients.client_contacts (workspace_id, client_id, name, email, phone, role)
           values (:w, :c, :name, :email, :phone, :role)
           returning id, client_id, name, email, phone, role, created_at""",
        w=workspace_id, c=client_id, **data,
    )
    assert row is not None
    return row


async def update_contact(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID,
                         contact_id: uuid.UUID, changes: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {k: v for k, v in changes.items() if k in ("name", "email", "phone", "role")}
    sets = ", ".join(f"{k} = :{k}" for k in allowed) or "name = name"
    return await fetch_one(
        conn,
        f"""update clients.client_contacts set {sets}
            where workspace_id = :w and client_id = :c and id = :i
            returning id, client_id, name, email, phone, role, created_at""",
        w=workspace_id, c=client_id, i=contact_id, **allowed,
    )


async def delete_contact(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID,
                         contact_id: uuid.UUID) -> int:
    return await execute(
        conn, "delete from clients.client_contacts where workspace_id = :w and client_id = :c and id = :i",
        w=workspace_id, c=client_id, i=contact_id,
    )


async def touch_client(conn: AsyncConnection, workspace_id: uuid.UUID, client_id: uuid.UUID) -> None:
    await execute(conn, "update clients.clients set updated_at = now() where workspace_id = :w and id = :i",
                  w=workspace_id, i=client_id)


# ------------------------------------------------------------------ links / search / purge
async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select c.id, c.workspace_id, c.name, c.company, c.email, c.archived_at from clients.clients c
           where c.workspace_id = :w and c.id = any(:ids) and core.can_read_entity(c.workspace_id, null, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select c.id, c.workspace_id, c.name, c.company, c.email, c.archived_at from clients.clients c
           where c.workspace_id = any(:ws) and core.can_read_entity(c.workspace_id, null, :v)
             and (c.name ilike :pat or c.company ilike :pat or c.email ilike :pat)
           order by (c.archived_at is not null), lower(c.name) limit :n""",
        ws=workspace_ids, v=viewer_id, pat=contains_pattern(q) or "%", n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from clients.client_contacts where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from clients.clients where workspace_id = :w", w=workspace_id)
