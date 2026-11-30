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
    await execute(conn, "delete from worklogs.project_blockers where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from worklogs.diary_entries where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from worklogs.worklogs where workspace_id = :w", w=workspace_id)


# --- Work log (diary) -------------------------------------------------------------------------------
# Visibility: the author sees their own entries (while they can read the entry's scope); anyone who can
# read the project sees project-linked entries. Mirrors the `diary_entries_read` RLS policy.
_DIARY_VISIBLE = """d.workspace_id = :w and core.can_read_entity(d.workspace_id, d.project_id, :viewer_id)
  and (d.user_id = :viewer_id or d.project_id is not null)"""

_DIARY_SELECT = """
select d.id, d.workspace_id, d.user_id, d.project_id, d.task_id, d.log_date, d.body, d.minutes,
       d.created_at, d.updated_at, p.name as project_name,
       jsonb_build_object('id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) as "user"
from worklogs.diary_entries d
join core.users u on u.id = d.user_id
left join core.projects p on p.id = d.project_id
"""

_DIARY_FILTERS = """
  and (cast(:u as uuid) is null or d.user_id = :u)
  and (cast(:p as uuid) is null or d.project_id = :p)
  and (cast(:t as uuid) is null or d.task_id = :t)
  and (cast(:df as date) is null or d.log_date >= :df)
  and (cast(:dt as date) is null or d.log_date <= :dt)"""


async def diary_get(conn: AsyncConnection, workspace_id: uuid.UUID, entry_id: uuid.UUID,
                    viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, _DIARY_SELECT + " where d.id = :id and " + _DIARY_VISIBLE,
                           w=workspace_id, id=entry_id, viewer_id=viewer_id)


async def diary_list(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, *,
                     user_id: uuid.UUID | None, project_id: uuid.UUID | None, task_id: uuid.UUID | None,
                     date_from: date | None, date_to: date | None, after: tuple[date, uuid.UUID] | None,
                     limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        _DIARY_SELECT + " where " + _DIARY_VISIBLE + _DIARY_FILTERS + """
          and (not :has_after or (d.log_date, d.id) < (cast(:ad as date), cast(:ai as uuid)))
        order by d.log_date desc, d.id desc limit :n""",
        w=workspace_id, viewer_id=viewer_id, u=user_id, p=project_id, t=task_id, df=date_from, dt=date_to,
        has_after=after is not None, ad=after[0] if after else None, ai=after[1] if after else None, n=limit,
    )


async def diary_day_entries(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                            day: date) -> list[dict[str, Any]]:
    """The viewer's own entries for one day, oldest first (a diary reads top to bottom)."""
    return await fetch_all(
        conn, _DIARY_SELECT + " where " + _DIARY_VISIBLE + """ and d.user_id = :viewer_id and d.log_date = :day
        order by d.created_at, d.id""",
        w=workspace_id, viewer_id=viewer_id, day=day,
    )


async def diary_summary(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, *,
                        user_id: uuid.UUID | None, project_id: uuid.UUID | None, date_from: date,
                        date_to: date) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select d.log_date as date, count(*) as entries, coalesce(sum(d.minutes), 0) as minutes
           from worklogs.diary_entries d where """ + _DIARY_VISIBLE + _DIARY_FILTERS + """
           group by d.log_date order by d.log_date""",
        w=workspace_id, viewer_id=viewer_id, u=user_id, p=project_id, t=None, df=date_from, dt=date_to,
    )


async def diary_insert(conn: AsyncConnection, *, workspace_id: uuid.UUID, user_id: uuid.UUID,
                       project_id: uuid.UUID | None, task_id: uuid.UUID | None, log_date: date, body: str,
                       minutes: int | None) -> uuid.UUID:
    return await fetch_val(
        conn,
        """insert into worklogs.diary_entries (workspace_id, user_id, project_id, task_id, log_date, body, minutes)
           values (:w, :u, :p, :t, :d, :b, :m) returning id""",
        w=workspace_id, u=user_id, p=project_id, t=task_id, d=log_date, b=body, m=minutes,
    )


async def diary_update(conn: AsyncConnection, entry_id: uuid.UUID, fields: dict[str, Any]) -> None:
    cols = [k for k in fields if k in ("project_id", "task_id", "log_date", "body", "minutes")]
    if not cols:
        return
    sets = ", ".join(f"{c} = :{c}" for c in cols)
    await execute(conn, f"update worklogs.diary_entries set {sets} where id = :id",  # noqa: S608 - whitelisted columns
                  id=entry_id, **{c: fields[c] for c in cols})


async def diary_delete(conn: AsyncConnection, entry_id: uuid.UUID) -> None:
    await execute(conn, "delete from worklogs.diary_entries where id = :id", id=entry_id)


# --- Project blockers -------------------------------------------------------------------------------
_BLOCKER_SELECT = """
select b.id, b.workspace_id, b.project_id, b.title, b.category, b.details, b.started_on, b.resolved_on,
       b.pauses_work, b.created_by, b.created_at, b.updated_at,
       jsonb_build_object('id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) as raised_by,
       case when r.id is null then null
            else jsonb_build_object('id', r.id, 'display_name', r.display_name, 'avatar_url', r.avatar_url) end as resolved_by
from worklogs.project_blockers b
join core.users u on u.id = b.created_by
left join core.users r on r.id = b.resolved_by
"""


async def blocker_get(conn: AsyncConnection, workspace_id: uuid.UUID, blocker_id: uuid.UUID,
                      viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn, _BLOCKER_SELECT + """ where b.workspace_id = :w and b.id = :id
                                    and core.can_read_entity(b.workspace_id, b.project_id, :viewer_id)""",
        w=workspace_id, id=blocker_id, viewer_id=viewer_id,
    )


async def blocker_list(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                       project_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn, _BLOCKER_SELECT + """ where b.workspace_id = :w and b.project_id = :p
                                    and core.can_read_entity(b.workspace_id, b.project_id, :viewer_id)
                                    order by b.started_on desc, b.id desc""",
        w=workspace_id, p=project_id, viewer_id=viewer_id,
    )


async def blocker_insert(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID, title: str,
                         category: str, details: str | None, started_on: date, resolved_on: date | None,
                         pauses_work: bool, created_by: uuid.UUID) -> uuid.UUID:
    return await fetch_val(
        conn,
        """insert into worklogs.project_blockers (workspace_id, project_id, title, category, details, started_on,
                                                  resolved_on, pauses_work, created_by, resolved_by)
           values (:w, :p, :t, :c, :d, :s, :r, :pw, :u, case when cast(:r as date) is null then null else cast(:u as uuid) end)
           returning id""",
        w=workspace_id, p=project_id, t=title, c=category, d=details, s=started_on, r=resolved_on, pw=pauses_work,
        u=created_by,
    )


async def blocker_update(conn: AsyncConnection, blocker_id: uuid.UUID, fields: dict[str, Any]) -> None:
    cols = [k for k in fields if k in ("title", "category", "details", "started_on", "resolved_on", "pauses_work",
                                       "resolved_by")]
    if not cols:
        return
    sets = ", ".join(f"{c} = :{c}" for c in cols)
    await execute(conn, f"update worklogs.project_blockers set {sets} where id = :id",  # noqa: S608 - whitelisted
                  id=blocker_id, **{c: fields[c] for c in cols})


async def blocker_delete(conn: AsyncConnection, blocker_id: uuid.UUID) -> None:
    await execute(conn, "delete from worklogs.project_blockers where id = :id", id=blocker_id)


async def project_slug(conn: AsyncConnection, project_id: uuid.UUID) -> str | None:
    return await fetch_val(conn, "select slug from core.projects where id = :p", p=project_id)
