"""The only place people SQL lives. People are workspace-scoped: reads use core.can_read_entity(ws, null, viewer)."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

_COLS = """p.id, p.workspace_id, p.full_name, p.email, p.phone, p.company, p.title, p.tags, p.notes, p.avatar_url,
           p.linked_user_id, lu.display_name as linked_user_name, p.created_by, p.created_at, p.updated_at"""
_FROM = "people.people p left join core.users lu on lu.id = p.linked_user_id"
_FIELDS = ("full_name", "email", "phone", "company", "title", "tags", "notes", "avatar_url", "linked_user_id")


async def list_people(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, q: str | None,
                      tag: str | None, after: tuple[str, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS}, lower(p.full_name) as sort_name from {_FROM}
            where p.workspace_id = :w and core.can_read_entity(p.workspace_id, null, :v)
              and (cast(:q as text) is null or p.full_name ilike '%' || cast(:q as text) || '%'
                   or p.email ilike '%' || cast(:q as text) || '%' or p.company ilike '%' || cast(:q as text) || '%')
              and (cast(:t as text) is null or cast(:t as text) = any(p.tags))
              and (cast(:an as text) is null or (lower(p.full_name), p.id) > (cast(:an as text), cast(:ai as uuid)))
            order by lower(p.full_name), p.id limit :n""",
        w=workspace_id, v=viewer_id, q=q, t=tag, an=after[0] if after else None, ai=after[1] if after else None,
        n=limit,
    )


async def recent(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS} from {_FROM}
            where p.workspace_id = :w and core.can_read_entity(p.workspace_id, null, :v)
            order by p.created_at desc, p.id desc limit :n""",
        w=workspace_id, v=viewer_id, n=limit,
    )


async def tags(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select t.tag, count(*)::int as count
           from people.people p cross join lateral unnest(p.tags) as t(tag)
           where p.workspace_id = :w and core.can_read_entity(p.workspace_id, null, :v)
           group by t.tag order by count(*) desc, t.tag limit 200""",
        w=workspace_id, v=viewer_id,
    )


async def get(conn: AsyncConnection, workspace_id: uuid.UUID, person_id: uuid.UUID,
              viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_COLS} from {_FROM}
            where p.id = :id and p.workspace_id = :w and core.can_read_entity(p.workspace_id, null, :v)""",
        id=person_id, w=workspace_id, v=viewer_id,
    )


async def find_by_email(conn: AsyncConnection, workspace_id: uuid.UUID, email: str) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_COLS} from {_FROM} where p.workspace_id = :w and lower(p.email) = lower(:e)
            order by p.created_at limit 1""",
        w=workspace_id, e=email,
    )


async def existing_emails(conn: AsyncConnection, workspace_id: uuid.UUID, emails: list[str]) -> set[str]:
    if not emails:
        return set()
    rows = await fetch_all(conn, "select lower(email) as e from people.people where workspace_id = :w "
                                 "and lower(email) = any(:es)", w=workspace_id, es=emails)
    return {r["e"] for r in rows}


async def is_workspace_member(conn: AsyncConnection, workspace_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select core.is_workspace_member(:w, :u)", w=workspace_id, u=user_id))


async def insert(conn: AsyncConnection, *, workspace_id: uuid.UUID, created_by: uuid.UUID,
                 values: dict[str, Any]) -> uuid.UUID:
    pid = await fetch_val(
        conn,
        """insert into people.people (workspace_id, full_name, email, phone, company, title, tags, notes, avatar_url,
             linked_user_id, created_by)
           values (:w, :full_name, :email, :phone, :company, :title, :tags, :notes, :avatar_url, :linked_user_id, :u)
           returning id""",
        w=workspace_id, u=created_by, **{k: values.get(k) for k in _FIELDS},
    )
    assert isinstance(pid, uuid.UUID)
    return pid


async def update(conn: AsyncConnection, person_id: uuid.UUID, values: dict[str, Any]) -> None:
    await execute(
        conn,
        """update people.people set full_name = :full_name, email = :email, phone = :phone, company = :company,
             title = :title, tags = :tags, notes = :notes, avatar_url = :avatar_url, linked_user_id = :linked_user_id
           where id = :id""",
        id=person_id, **{k: values.get(k) for k in _FIELDS},
    )


async def delete(conn: AsyncConnection, person_id: uuid.UUID) -> None:
    await execute(conn, "delete from people.people where id = :id", id=person_id)


async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select p.id, p.workspace_id, p.full_name, p.email, p.company, p.title from people.people p
           where p.workspace_id = :w and p.id = any(:ids) and core.can_read_entity(p.workspace_id, null, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select p.id, p.workspace_id, p.full_name, p.email, p.company, p.title from people.people p
           where p.workspace_id = any(:ws) and core.can_read_entity(p.workspace_id, null, :v)
             and (p.full_name ilike '%' || :q || '%' or p.email ilike '%' || :q || '%'
                  or p.company ilike '%' || :q || '%')
           order by lower(p.full_name) limit :n""",
        ws=workspace_ids, q=q, v=viewer_id, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from people.people where workspace_id = :w", w=workspace_id)
