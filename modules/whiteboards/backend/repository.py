"""The only place whiteboards SQL lives."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import as_json, execute, fetch_all, fetch_one, fetch_val

_LIST_COLS = """b.id, b.workspace_id, b.project_id, b.title, b.revision, b.thumbnail_svg, b.created_by, b.updated_by,
                b.created_at, b.updated_at"""


async def list_boards(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, limit: int,
                      before: tuple[datetime, uuid.UUID] | None, project_id: uuid.UUID | None,
                      q: str | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_LIST_COLS}, u.display_name as updated_by_name
            from whiteboards.boards b left join core.users u on u.id = b.updated_by
            where b.workspace_id = :w and core.can_read_entity(b.workspace_id, b.project_id, :v)
              and (cast(:pid as uuid) is null or b.project_id = :pid)
              and (cast(:q as text) is null or b.title ilike :q)
              and (cast(:bt as timestamptz) is null
                   or (b.updated_at, b.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
            order by b.updated_at desc, b.id desc limit :n""",
        w=workspace_id, v=viewer_id, pid=project_id, q=f"%{q}%" if q else None,
        bt=before[0] if before else None, bi=before[1] if before else None, n=limit,
    )


async def get_board(conn: AsyncConnection, *, workspace_id: uuid.UUID, board_id: uuid.UUID, viewer_id: uuid.UUID,
                    for_update: bool = False) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_LIST_COLS}, b.snapshot, b.last_event_at, u.display_name as updated_by_name
            from whiteboards.boards b left join core.users u on u.id = b.updated_by
            where b.workspace_id = :w and b.id = :id and core.can_read_entity(b.workspace_id, b.project_id, :v)
            {"for update of b" if for_update else ""}""",
        w=workspace_id, id=board_id, v=viewer_id,
    )


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select 1 from core.projects where id = :p and workspace_id = :w",
                                p=project_id, w=workspace_id))


async def insert_board(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID | None, title: str,
                       snapshot: dict[str, Any], actor_id: uuid.UUID) -> uuid.UUID:
    rid = await fetch_val(
        conn,
        """insert into whiteboards.boards (workspace_id, project_id, title, snapshot, created_by, updated_by)
           values (:w, :p, :t, cast(:s as jsonb), :u, :u) returning id""",
        w=workspace_id, p=project_id, t=title, s=as_json(snapshot), u=actor_id,
    )
    return uuid.UUID(str(rid))


async def update_meta(conn: AsyncConnection, *, workspace_id: uuid.UUID, board_id: uuid.UUID, fields: dict[str, Any],
                      actor_id: uuid.UUID) -> None:
    sets = [f"{k} = :{k}" for k in fields]
    await execute(conn, f"update whiteboards.boards set {', '.join([*sets, 'updated_by = :u'])} "
                        "where workspace_id = :w and id = :id",
                  w=workspace_id, id=board_id, u=actor_id, **fields)


async def save_snapshot(conn: AsyncConnection, *, workspace_id: uuid.UUID, board_id: uuid.UUID, expected: int,
                        snapshot: dict[str, Any], thumbnail_svg: str | None, set_thumbnail: bool,
                        actor_id: uuid.UUID, touch_event: bool) -> int | None:
    """Compare-and-swap on `revision`; None when someone else saved first."""
    rev = await fetch_val(
        conn,
        """update whiteboards.boards
              set snapshot = cast(:s as jsonb), revision = revision + 1, updated_by = :u,
                  thumbnail_svg = case when :st then :th else thumbnail_svg end,
                  last_event_at = case when :te then now() else last_event_at end
            where workspace_id = :w and id = :id and revision = :r
            returning revision""",
        s=as_json(snapshot), u=actor_id, st=set_thumbnail, th=thumbnail_svg, te=touch_event, w=workspace_id,
        id=board_id, r=expected,
    )
    return int(rev) if rev is not None else None


async def delete_board(conn: AsyncConnection, *, workspace_id: uuid.UUID, board_id: uuid.UUID) -> int:
    return await execute(conn, "delete from whiteboards.boards where workspace_id = :w and id = :id",
                         w=workspace_id, id=board_id)


async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select b.id, b.workspace_id, b.project_id, b.title, b.updated_at from whiteboards.boards b
           where b.workspace_id = :w and b.id = any(:ids) and core.can_read_entity(b.workspace_id, b.project_id, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select b.id, b.workspace_id, b.project_id, b.title, b.updated_at from whiteboards.boards b
           where b.workspace_id = any(:ws) and b.title ilike :q
             and core.can_read_entity(b.workspace_id, b.project_id, :v)
           order by b.updated_at desc limit :n""",
        ws=workspace_ids, q=f"%{q}%", v=viewer_id, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from whiteboards.boards where workspace_id = :w", w=workspace_id)
