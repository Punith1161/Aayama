"""The only place notes SQL lives. Every read filters with core.can_read_entity."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import as_json, execute, fetch_all, fetch_one, fetch_val

_COLS = """n.id, n.workspace_id, n.project_id, n.title, n.slug, n.plain_text, n.created_by, n.updated_by,
  n.created_at, n.updated_at, u.display_name as updated_by_name,
  coalesce((select array_agg(t.tag order by t.tag) from notes.note_tags t where t.note_id = n.id), '{}') as tags,
  exists (select 1 from notes.note_favourites f where f.note_id = n.id and f.user_id = :viewer_id) as is_favourite"""

_FROM = "from notes.notes n left join core.users u on u.id = n.updated_by"


async def is_workspace_member(conn: AsyncConnection, workspace_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select core.is_workspace_member(:w, :u)", w=workspace_id, u=user_id))


async def insert_note(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID | None, title: str,
                      slug: str, content: dict[str, Any], plain_text: str, actor_id: uuid.UUID) -> uuid.UUID:
    new_id = await fetch_val(
        conn,
        """insert into notes.notes (workspace_id, project_id, title, slug, content, plain_text, created_by, updated_by)
           values (:w, :p, :t, :s, cast(:c as jsonb), :x, :u, :u) returning id""",
        w=workspace_id, p=project_id, t=title, s=slug, c=as_json(content), x=plain_text, u=actor_id,
    )
    return uuid.UUID(str(new_id))


async def get_note(conn: AsyncConnection, workspace_id: uuid.UUID, note_id: uuid.UUID,
                   viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_COLS}, n.content {_FROM}
            where n.id = :id and n.workspace_id = :w and core.can_read_entity(n.workspace_id, n.project_id, :viewer_id)""",
        id=note_id, w=workspace_id, viewer_id=viewer_id,
    )


async def id_by_slug(conn: AsyncConnection, workspace_id: uuid.UUID, slug: str) -> uuid.UUID | None:
    v = await fetch_val(conn, "select id from notes.notes where workspace_id = :w and slug = :s", w=workspace_id, s=slug)
    return uuid.UUID(str(v)) if v else None


async def update_note(conn: AsyncConnection, note_id: uuid.UUID, actor_id: uuid.UUID, changes: dict[str, Any]) -> None:
    sets, params = ["updated_by = :u"], {"id": note_id, "u": actor_id}
    for col in ("title", "slug", "project_id", "plain_text"):
        if col in changes:
            sets.append(f"{col} = :{col}")
            params[col] = changes[col]
    if "content" in changes:
        sets.append("content = cast(:content as jsonb)")
        params["content"] = as_json(changes["content"])
    await execute(conn, f"update notes.notes set {', '.join(sets)} where id = :id", **params)


async def delete_note(conn: AsyncConnection, note_id: uuid.UUID) -> None:
    await execute(conn, "delete from notes.notes where id = :id", id=note_id)


async def set_tags(conn: AsyncConnection, workspace_id: uuid.UUID, note_id: uuid.UUID, tags: list[str]) -> None:
    await execute(conn, "delete from notes.note_tags where note_id = :n and not (tag = any(:t))", n=note_id, t=tags)
    for tag in tags:
        await execute(conn, """insert into notes.note_tags (workspace_id, note_id, tag) values (:w, :n, :t)
                               on conflict do nothing""", w=workspace_id, n=note_id, t=tag)


async def list_notes(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, q: str | None,
                     tag: str | None, project_id: uuid.UUID | None, favourites: bool,
                     before: tuple[datetime, uuid.UUID] | None, offset: int, limit: int) -> list[dict[str, Any]]:
    """Without `q`: newest edit first, keyset cursor. With `q`: ranked full-text search, offset cursor."""
    order = ("ts_rank(n.search, websearch_to_tsquery('english', :q)) desc, n.updated_at desc, n.id desc" if q
             else "n.updated_at desc, n.id desc")
    return await fetch_all(
        conn,
        f"""select {_COLS} {_FROM}
            where n.workspace_id = :w and core.can_read_entity(n.workspace_id, n.project_id, :viewer_id)
              and (cast(:q as text) is null or n.search @@ websearch_to_tsquery('english', :q))
              and (cast(:tag as text) is null or exists (select 1 from notes.note_tags t where t.note_id = n.id and t.tag = :tag))
              and (cast(:pid as uuid) is null or n.project_id = :pid)
              and (not :fav or exists (select 1 from notes.note_favourites f where f.note_id = n.id and f.user_id = :viewer_id))
              and (cast(:bt as timestamptz) is null or (n.updated_at, n.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
            order by {order} limit :n offset :off""",
        w=workspace_id, viewer_id=viewer_id, q=q, tag=tag, pid=project_id, fav=favourites,
        bt=before[0] if before else None, bi=before[1] if before else None, n=limit, off=offset,
    )


async def list_tags(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select t.tag, count(*) as count from notes.note_tags t join notes.notes n on n.id = t.note_id
           where t.workspace_id = :w and core.can_read_entity(n.workspace_id, n.project_id, :v)
           group by t.tag order by count(*) desc, t.tag limit 200""",
        w=workspace_id, v=viewer_id,
    )


async def set_favourite(conn: AsyncConnection, workspace_id: uuid.UUID, user_id: uuid.UUID, note_id: uuid.UUID,
                        on: bool) -> None:
    if on:
        await execute(conn, """insert into notes.note_favourites (workspace_id, user_id, note_id) values (:w, :u, :n)
                               on conflict do nothing""", w=workspace_id, u=user_id, n=note_id)
    else:
        await execute(conn, "delete from notes.note_favourites where user_id = :u and note_id = :n", u=user_id, n=note_id)


async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select n.id, n.workspace_id, n.project_id, n.title, n.slug, n.plain_text, n.updated_at from notes.notes n
           where n.workspace_id = :w and n.id = any(:ids) and core.can_read_entity(n.workspace_id, n.project_id, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    return await fetch_all(
        conn,
        """select n.id, n.workspace_id, n.project_id, n.title, n.slug, n.plain_text, n.updated_at from notes.notes n
           where n.workspace_id = any(:ws) and core.can_read_entity(n.workspace_id, n.project_id, :v)
             and (n.search @@ websearch_to_tsquery('english', :q) or n.title ilike :like)
           order by ts_rank(n.search, websearch_to_tsquery('english', :q)) desc, n.updated_at desc limit :n""",
        ws=workspace_ids, v=viewer_id, q=q, like=like, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from notes.note_favourites where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from notes.note_tags where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from notes.notes where workspace_id = :w", w=workspace_id)
