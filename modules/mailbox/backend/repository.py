"""The only place mailbox SQL lives.

Visibility: a message is readable by its owner (while a workspace member) or, once linked to a project,
by anyone who can read that project. Both branches go through core.can_read_entity."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

VISIBLE = """((m.owner_id = :v and core.can_read_entity(m.workspace_id, null, :v))
              or (m.project_id is not null and core.can_read_entity(m.workspace_id, m.project_id, :v)))"""
_COLS = """m.id, m.workspace_id, m.account_id, m.owner_id, ou.display_name as owner_name, m.project_id,
           p.name as project_name, m.direction, m.from_address, m.to_addresses, m.subject, m.body_text, m.received_at,
           m.category, m.is_read, (m.owner_id = :v) as is_mine, m.created_at, m.updated_at"""
_FROM = """mailbox.mail_messages m left join core.users ou on ou.id = m.owner_id
           left join core.projects p on p.id = m.project_id"""


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select exists (select 1 from core.projects where id = :p and workspace_id = :w)",
                                p=project_id, w=workspace_id))


# --------------------------------------------------------------------------- messages
async def list_messages(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                        project_id: uuid.UUID | None, category: str | None, unread: bool | None, q: str | None,
                        before: tuple[datetime, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    """Without project_id: the viewer's own mailbox. With project_id: messages linked to that project."""
    return await fetch_all(
        conn,
        f"""select {_COLS} from {_FROM}
            where m.workspace_id = :w and {VISIBLE}
              and (case when cast(:p as uuid) is null then m.owner_id = :v else m.project_id = cast(:p as uuid) end)
              and (cast(:c as text) is null or m.category = cast(:c as text))
              and (cast(:u as boolean) is null or m.is_read = not cast(:u as boolean))
              and (cast(:q as text) is null or m.subject ilike '%' || cast(:q as text) || '%'
                   or m.from_address ilike '%' || cast(:q as text) || '%')
              and (cast(:bt as timestamptz) is null
                   or (m.received_at, m.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
            order by m.received_at desc, m.id desc limit :n""",
        w=workspace_id, v=viewer_id, p=project_id, c=category, u=unread, q=q,
        bt=before[0] if before else None, bi=before[1] if before else None, n=limit,
    )


async def counts(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select m.category, count(*)::int as total, count(*) filter (where not m.is_read)::int as unread
            from mailbox.mail_messages m
            where m.workspace_id = :w and m.owner_id = :v and {VISIBLE}
            group by m.category""",
        w=workspace_id, v=viewer_id,
    )


async def get_message(conn: AsyncConnection, workspace_id: uuid.UUID, mail_id: uuid.UUID,
                      viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn, f"select {_COLS} from {_FROM} where m.id = :id and m.workspace_id = :w and {VISIBLE}",
        id=mail_id, w=workspace_id, v=viewer_id,
    )


async def insert_message(conn: AsyncConnection, *, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                         values: dict[str, Any]) -> uuid.UUID:
    mid = await fetch_val(
        conn,
        """insert into mailbox.mail_messages (workspace_id, owner_id, account_id, project_id, direction, from_address,
             to_addresses, subject, body_text, received_at, category, is_read)
           values (:w, :o, :account_id, :project_id, :direction, :from_address, :to_addresses, :subject, :body_text,
             coalesce(cast(:received_at as timestamptz), now()), :category, :is_read)
           returning id""",
        w=workspace_id, o=owner_id, **values,
    )
    assert isinstance(mid, uuid.UUID)
    return mid


async def update_message(conn: AsyncConnection, mail_id: uuid.UUID, *, category: str, is_read: bool,
                         project_id: uuid.UUID | None) -> None:
    await execute(conn, "update mailbox.mail_messages set category = :c, is_read = :r, project_id = :p where id = :id",
                  id=mail_id, c=category, r=is_read, p=project_id)


async def delete_message(conn: AsyncConnection, mail_id: uuid.UUID) -> None:
    await execute(conn, "delete from mailbox.mail_messages where id = :id", id=mail_id)


# --------------------------------------------------------------------------- rules
async def list_rules(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select r.id, r.field, r.contains, r.category, r.position, r.created_at from mailbox.category_rules r
           where r.workspace_id = :w and r.owner_id = :o and core.can_read_entity(r.workspace_id, null, :o)
           order by r.position, r.created_at, r.id""",
        w=workspace_id, o=owner_id,
    )


async def get_rule(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                   rule_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        """select id, field, contains, category, position, created_at from mailbox.category_rules
           where id = :id and workspace_id = :w and owner_id = :o""",
        id=rule_id, w=workspace_id, o=owner_id,
    )


async def insert_rule(conn: AsyncConnection, *, workspace_id: uuid.UUID, owner_id: uuid.UUID, field: str,
                      contains: str, category: str, position: int) -> uuid.UUID:
    rid = await fetch_val(
        conn,
        """insert into mailbox.category_rules (workspace_id, owner_id, field, contains, category, position)
           values (:w, :o, :f, :c, :cat, :pos) returning id""",
        w=workspace_id, o=owner_id, f=field, c=contains, cat=category, pos=position,
    )
    assert isinstance(rid, uuid.UUID)
    return rid


async def update_rule(conn: AsyncConnection, rule_id: uuid.UUID, *, field: str, contains: str, category: str,
                      position: int) -> None:
    await execute(conn, """update mailbox.category_rules set field = :f, contains = :c, category = :cat,
                             position = :pos where id = :id""",
                  id=rule_id, f=field, c=contains, cat=category, pos=position)


async def delete_rule(conn: AsyncConnection, rule_id: uuid.UUID) -> None:
    await execute(conn, "delete from mailbox.category_rules where id = :id", id=rule_id)


# --------------------------------------------------------------------------- accounts
async def list_accounts(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select a.id, a.label, a.address, a.created_at from mailbox.mail_accounts a
           where a.workspace_id = :w and a.owner_id = :o and core.can_read_entity(a.workspace_id, null, :o)
           order by lower(a.label), a.id""",
        w=workspace_id, o=owner_id,
    )


async def account_owned(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                        account_id: uuid.UUID) -> bool:
    return bool(await fetch_val(
        conn, "select exists (select 1 from mailbox.mail_accounts where id = :a and workspace_id = :w and owner_id = :o)",
        a=account_id, w=workspace_id, o=owner_id))


async def insert_account(conn: AsyncConnection, *, workspace_id: uuid.UUID, owner_id: uuid.UUID, label: str,
                         address: str) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into mailbox.mail_accounts (workspace_id, owner_id, label, address) values (:w, :o, :l, :a)
           returning id, label, address, created_at""",
        w=workspace_id, o=owner_id, l=label, a=address,
    )
    assert row is not None
    return row


async def delete_account(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                         account_id: uuid.UUID) -> int:
    return await execute(conn, "delete from mailbox.mail_accounts where id = :a and workspace_id = :w and owner_id = :o",
                         a=account_id, w=workspace_id, o=owner_id)


# --------------------------------------------------------------------------- links, search, purge
async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select m.id, m.workspace_id, m.project_id, m.subject, m.from_address, m.category, m.received_at
            from mailbox.mail_messages m
            where m.workspace_id = :w and m.id = any(:ids) and {VISIBLE}""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select m.id, m.workspace_id, m.project_id, m.subject, m.from_address, m.category, m.received_at
            from mailbox.mail_messages m
            where m.workspace_id = any(:ws) and {VISIBLE}
              and (m.subject ilike '%' || :q || '%' or m.from_address ilike '%' || :q || '%')
            order by m.received_at desc limit :n""",
        ws=workspace_ids, q=q, v=viewer_id, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    for table in ("mail_messages", "category_rules", "mail_accounts"):
        await execute(conn, f"delete from mailbox.{table} where workspace_id = :w", w=workspace_id)  # noqa: S608
