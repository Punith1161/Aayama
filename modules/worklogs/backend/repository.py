"""The only place worklogs SQL lives. Never touches the tasks schema (task data comes via the Tasks port)."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

_SELECT = """
select w.id, w.workspace_id, w.user_id, w.task_id, w.project_id, w.work_date, w.minutes, w.note, w.billable,
       w.created_at, w.updated_at, p.name as project_name,
       jsonb_build_object('id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) as "user"
from worklogs.worklogs w
join core.users u on u.id = w.user_id
left join core.projects p on p.id = w.project_id
"""


async def get(conn: AsyncConnection, workspace_id: uuid.UUID, worklog_id: uuid.UUID,
              viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn, _SELECT + """ where w.workspace_id = :w and w.id = :id
                            and core.can_read_entity(w.workspace_id, w.project_id, :viewer_id)""",
        w=workspace_id, id=worklog_id, viewer_id=viewer_id,
    )


async def list_logs(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, *,
                    user_id: uuid.UUID | None, project_id: uuid.UUID | None, task_id: uuid.UUID | None,
                    date_from: date | None, date_to: date | None, after: tuple[date, uuid.UUID] | None,
                    limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        _SELECT + """
        where w.workspace_id = :w and core.can_read_entity(w.workspace_id, w.project_id, :viewer_id)
          and (cast(:u as uuid) is null or w.user_id = :u)
          and (cast(:p as uuid) is null or w.project_id = :p)
          and (cast(:t as uuid) is null or w.task_id = :t)
          and (cast(:df as date) is null or w.work_date >= :df)
          and (cast(:dt as date) is null or w.work_date <= :dt)
          and (not :has_after or (w.work_date, w.id) < (cast(:ad as date), cast(:ai as uuid)))
        order by w.work_date desc, w.id desc limit :n""",
        w=workspace_id, viewer_id=viewer_id, u=user_id, p=project_id, t=task_id, df=date_from, dt=date_to,
        has_after=after is not None, ad=after[0] if after else None, ai=after[1] if after else None, n=limit,
    )


async def sum_minutes(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, *,
                      user_id: uuid.UUID | None, project_id: uuid.UUID | None, task_id: uuid.UUID | None,
                      date_from: date | None, date_to: date | None) -> int:
    return int(await fetch_val(
        conn,
        """select coalesce(sum(minutes), 0) from worklogs.worklogs w
           where w.workspace_id = :w and core.can_read_entity(w.workspace_id, w.project_id, :viewer_id)
             and (cast(:u as uuid) is null or w.user_id = :u)
             and (cast(:p as uuid) is null or w.project_id = :p)
             and (cast(:t as uuid) is null or w.task_id = :t)
             and (cast(:df as date) is null or w.work_date >= :df)
             and (cast(:dt as date) is null or w.work_date <= :dt)""",
        w=workspace_id, viewer_id=viewer_id, u=user_id, p=project_id, t=task_id, df=date_from, dt=date_to,
    ))


async def insert(conn: AsyncConnection, *, workspace_id: uuid.UUID, user_id: uuid.UUID, task_id: uuid.UUID | None,
                 project_id: uuid.UUID | None, work_date: date, minutes: int, note: str, billable: bool,
                 created_by: uuid.UUID) -> uuid.UUID:
    return await fetch_val(
        conn,
        """insert into worklogs.worklogs (workspace_id, user_id, task_id, project_id, work_date, minutes, note,
                                          billable, created_by)
           values (:w, :u, :t, :p, :d, :m, :n, :b, :c) returning id""",
        w=workspace_id, u=user_id, t=task_id, p=project_id, d=work_date, m=minutes, n=note, b=billable, c=created_by,
    )


async def update(conn: AsyncConnection, worklog_id: uuid.UUID, fields: dict[str, Any]) -> None:
    cols = [k for k in fields if k in ("task_id", "project_id", "work_date", "minutes", "note", "billable")]
    if not cols:
        return
    sets = ", ".join(f"{c} = :{c}" for c in cols)
    await execute(conn, f"update worklogs.worklogs set {sets} where id = :id",  # noqa: S608 - whitelisted columns
                  id=worklog_id, **{c: fields[c] for c in cols})


async def delete(conn: AsyncConnection, worklog_id: uuid.UUID) -> None:
    await execute(conn, "delete from worklogs.worklogs where id = :id", id=worklog_id)


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select exists (select 1 from core.projects where id = :p and workspace_id = :w)",
                                p=project_id, w=workspace_id))


async def member_totals(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID,
                        date_from: date | None, date_to: date | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select jsonb_build_object('id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) as "user",
                  sum(w.minutes) as minutes, coalesce(sum(w.minutes) filter (where w.billable), 0) as billable_minutes
           from worklogs.worklogs w join core.users u on u.id = w.user_id
           where w.workspace_id = :w and w.project_id = :p
             and (cast(:df as date) is null or w.work_date >= :df)
             and (cast(:dt as date) is null or w.work_date <= :dt)
           group by u.id, u.display_name, u.avatar_url order by sum(w.minutes) desc""",
        w=workspace_id, p=project_id, df=date_from, dt=date_to,
    )


async def project_totals(conn: AsyncConnection, project_id: uuid.UUID) -> dict[str, int]:
    row = await fetch_one(
        conn,
        """select coalesce(sum(minutes), 0) as minutes, coalesce(sum(minutes) filter (where billable), 0) as billable
           from worklogs.worklogs where project_id = :p""",
        p=project_id,
    )
    assert row is not None
    return {"minutes": int(row["minutes"]), "billable_minutes": int(row["billable"])}


async def workspace_slug(conn: AsyncConnection, workspace_id: uuid.UUID) -> str | None:
    return await fetch_val(conn, "select slug from core.workspaces where id = :w", w=workspace_id)


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from worklogs.worklogs where workspace_id = :w", w=workspace_id)
