"""The only place timeline SQL lives."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import as_json, execute, fetch_all


async def insert_entry(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: str | None, event_id: uuid.UUID,
                       event_type: str, entity_type: str | None, entity_id: str | None, actor_id: uuid.UUID | None,
                       summary: str, icon: str, path: str | None, data: dict[str, Any], occurred_at: datetime,
                       visible_to: str | None = None) -> None:
    await execute(
        conn,
        """insert into timeline.entries (workspace_id, project_id, event_id, event_type, entity_type, entity_id,
             actor_id, summary, icon, path, data, occurred_at, visible_to)
           select :w, p.id, :e, :t, :et, cast(:eid as uuid), :a, :s, :i, :p, cast(:d as jsonb), :o, cast(:vt as uuid)
           from (select cast(:pid as uuid) as id) x
           left join core.projects p on p.id = x.id and p.workspace_id = :w
           on conflict (event_id) do nothing""",
        w=workspace_id, pid=project_id, e=event_id, t=event_type, et=entity_type, eid=entity_id, a=actor_id,
        s=summary, i=icon, p=path, d=as_json(data), o=occurred_at, vt=visible_to,
    )


async def list_entries(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, limit: int,
                       before: tuple[datetime, uuid.UUID] | None, entity_type: str | None, entity_id: uuid.UUID | None,
                       project_id: uuid.UUID | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select e.id, e.event_type, e.entity_type, e.entity_id, e.project_id, e.summary, e.icon, e.path,
                  e.occurred_at, e.actor_id, u.display_name as actor_name, u.avatar_url as actor_avatar
           from timeline.entries e left join core.users u on u.id = e.actor_id
           where e.workspace_id = :w and core.can_read_entity(e.workspace_id, e.project_id, :v)
             and (e.visible_to is null or e.visible_to = :v)
             and (cast(:et as text) is null or (e.entity_type = :et and e.entity_id = :eid))
             and (cast(:pid as uuid) is null or e.project_id = :pid)
             and (cast(:bt as timestamptz) is null or (e.occurred_at, e.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
           order by e.occurred_at desc, e.id desc limit :n""",
        w=workspace_id, v=viewer_id, et=entity_type, eid=entity_id, pid=project_id,
        bt=before[0] if before else None, bi=before[1] if before else None, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from timeline.entries where workspace_id = :w", w=workspace_id)
