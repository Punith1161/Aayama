"""The only place habits SQL lives. Every read filters with core.can_read_entity (workspace-scoped rows)."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

VIS = "core.can_read_entity({a}.workspace_id, null, :v)"


# ------------------------------------------------------------------ habits
async def list_habits(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                      include_archived: bool) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select h.* from habits.habits h
            where h.workspace_id = :w and {VIS.format(a='h')} and (cast(:arch as boolean) or h.archived_at is null)
            order by h.archived_at nulls first, h.created_at""",
        w=workspace_id, v=viewer_id, arch=include_archived,
    )


async def get_habit(conn: AsyncConnection, workspace_id: uuid.UUID, habit_id: uuid.UUID,
                    viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn, f"select h.* from habits.habits h where h.id = :i and h.workspace_id = :w and {VIS.format(a='h')}",
        i=habit_id, w=workspace_id, v=viewer_id,
    )


async def insert_habit(conn: AsyncConnection, *, workspace_id: uuid.UUID, name: str, icon: str, color: str,
                       cadence: str, target: int, created_by: uuid.UUID) -> uuid.UUID:
    hid = await fetch_val(
        conn,
        """insert into habits.habits (workspace_id, name, icon, color, cadence, target_per_period, created_by)
           values (:w, :n, :i, :c, :cad, :t, :u) returning id""",
        w=workspace_id, n=name, i=icon, c=color, cad=cadence, t=target, u=created_by,
    )
    return uuid.UUID(str(hid))


async def update_habit(conn: AsyncConnection, habit_id: uuid.UUID, changes: dict[str, Any]) -> None:
    allowed = {"name", "icon", "color", "cadence", "target_per_period"}
    cols = [k for k in changes if k in allowed]
    sets = [f"{c} = :{c}" for c in cols]
    if "archived" in changes and changes["archived"] is not None:
        sets.append("archived_at = case when cast(:archived as boolean) then coalesce(archived_at, now()) else null end")
        cols.append("archived")
    if not sets:
        return
    await execute(conn, f"update habits.habits set {', '.join(sets)} where id = :id", id=habit_id,
                  **{c: changes[c] for c in cols})


async def delete_habit(conn: AsyncConnection, habit_id: uuid.UUID) -> None:
    await execute(conn, "delete from habits.habits where id = :i", i=habit_id)


async def logs_for(conn: AsyncConnection, workspace_id: uuid.UUID, habit_ids: list[uuid.UUID],
                   since: date | None) -> list[dict[str, Any]]:
    if not habit_ids:
        return []
    return await fetch_all(
        conn,
        """select habit_id, log_date, count from habits.habit_logs
           where workspace_id = :w and habit_id = any(:ids) and (cast(:s as date) is null or log_date >= cast(:s as date))
           order by log_date""",
        w=workspace_id, ids=habit_ids, s=since,
    )


async def upsert_log(conn: AsyncConnection, *, workspace_id: uuid.UUID, habit_id: uuid.UUID, log_date: date,
                     count: int, created_by: uuid.UUID) -> bool:
    """Idempotent per (habit, day). Returns True when a new check-in row was created."""
    row = await fetch_one(
        conn,
        """insert into habits.habit_logs (workspace_id, habit_id, log_date, count, created_by)
           values (:w, :h, :d, :c, :u)
           on conflict (habit_id, log_date) do update set count = excluded.count
           returning (xmax = 0) as inserted""",
        w=workspace_id, h=habit_id, d=log_date, c=count, u=created_by,
    )
    return bool(row and row["inserted"])


async def delete_log(conn: AsyncConnection, habit_id: uuid.UUID, log_date: date) -> int:
    return await execute(conn, "delete from habits.habit_logs where habit_id = :h and log_date = :d",
                         h=habit_id, d=log_date)


async def record_milestone(conn: AsyncConnection, *, workspace_id: uuid.UUID, habit_id: uuid.UUID, milestone: int,
                           streak_start: date) -> bool:
    return bool(await execute(
        conn,
        """insert into habits.habit_milestones (workspace_id, habit_id, milestone, streak_start)
           values (:w, :h, :m, :s) on conflict do nothing""",
        w=workspace_id, h=habit_id, m=milestone, s=streak_start,
    ))


# ------------------------------------------------------------------ water & settings
async def water_goal(conn: AsyncConnection, workspace_id: uuid.UUID) -> int:
    v = await fetch_val(conn, "select water_goal_ml from habits.settings where workspace_id = :w", w=workspace_id)
    return int(v) if v is not None else 2000


async def set_water_goal(conn: AsyncConnection, workspace_id: uuid.UUID, goal: int) -> None:
    await execute(conn, """insert into habits.settings (workspace_id, water_goal_ml) values (:w, :g)
                           on conflict (workspace_id) do update set water_goal_ml = excluded.water_goal_ml""",
                  w=workspace_id, g=goal)


async def add_water(conn: AsyncConnection, workspace_id: uuid.UUID, log_date: date, delta: int) -> int:
    v = await fetch_val(
        conn,
        """insert into habits.water_logs (workspace_id, log_date, ml) values (:w, :d, greatest(0, least(20000, :m)))
           on conflict (workspace_id, log_date)
           do update set ml = greatest(0, least(20000, habits.water_logs.ml + :m)) returning ml""",
        w=workspace_id, d=log_date, m=delta,
    )
    return int(v or 0)


async def water_history(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, start: date,
                        end: date) -> dict[date, int]:
    rows = await fetch_all(
        conn,
        f"""select x.log_date, x.ml from habits.water_logs x
            where x.workspace_id = :w and {VIS.format(a='x')} and x.log_date between :s and :e""",
        w=workspace_id, v=viewer_id, s=start, e=end,
    )
    return {r["log_date"]: r["ml"] for r in rows}


# ------------------------------------------------------------------ books
_BOOK = f"""select b.*, coalesce(sum(s.pages), 0)::int as pages_read, max(s.read_on) as last_read_on
  from habits.books b left join habits.reading_sessions s on s.book_id = b.id
  where b.workspace_id = :w and {VIS.format(a='b')}"""


async def list_books(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                     status: str | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""{_BOOK} and (cast(:st as text) is null or b.status = cast(:st as text))
            group by b.id
            order by case b.status when 'reading' then 0 when 'want' then 1 else 2 end,
                     max(s.read_on) desc nulls last, b.created_at desc""",
        w=workspace_id, v=viewer_id, st=status,
    )


async def get_book(conn: AsyncConnection, workspace_id: uuid.UUID, book_id: uuid.UUID,
                   viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, f"{_BOOK} and b.id = :i group by b.id", w=workspace_id, v=viewer_id, i=book_id)


async def insert_book(conn: AsyncConnection, *, workspace_id: uuid.UUID, title: str, author: str,
                      total_pages: int | None, status: str, created_by: uuid.UUID) -> uuid.UUID:
    bid = await fetch_val(
        conn,
        """insert into habits.books (workspace_id, title, author, total_pages, status, created_by, finished_at)
           values (:w, :t, :a, :p, :s, :u, case when cast(:s as text) = 'finished' then now() end) returning id""",
        w=workspace_id, t=title, a=author, p=total_pages, s=status, u=created_by,
    )
    return uuid.UUID(str(bid))


async def update_book(conn: AsyncConnection, book_id: uuid.UUID, changes: dict[str, Any]) -> None:
    cols = [k for k in changes if k in {"title", "author", "total_pages", "status"}]
    if not cols:
        return
    sets = [f"{c} = :{c}" for c in cols]
    if "status" in cols:
        sets.append("finished_at = case when cast(:status as text) = 'finished' then coalesce(finished_at, now()) else null end")
    await execute(conn, f"update habits.books set {', '.join(sets)} where id = :id", id=book_id,
                  **{c: changes[c] for c in cols})


async def delete_book(conn: AsyncConnection, book_id: uuid.UUID) -> None:
    await execute(conn, "delete from habits.books where id = :i", i=book_id)


async def add_session(conn: AsyncConnection, *, workspace_id: uuid.UUID, book_id: uuid.UUID, read_on: date,
                      pages: int) -> None:
    await execute(conn, "insert into habits.reading_sessions (workspace_id, book_id, read_on, pages) "
                        "values (:w, :b, :d, :p)", w=workspace_id, b=book_id, d=read_on, p=pages)


async def current_book(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> uuid.UUID | None:
    rows = await list_books(conn, workspace_id, viewer_id, "reading")
    return rows[0]["id"] if rows else None


# ------------------------------------------------------------------ learning goals
async def list_goals(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select g.* from habits.learning_goals g where g.workspace_id = :w and {VIS.format(a='g')}
            order by (g.progress_percent = 100), g.target_date nulls last, g.created_at""",
        w=workspace_id, v=viewer_id,
    )


async def get_goal(conn: AsyncConnection, workspace_id: uuid.UUID, goal_id: uuid.UUID,
                   viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn, f"select g.* from habits.learning_goals g where g.id = :i and g.workspace_id = :w and {VIS.format(a='g')}",
        i=goal_id, w=workspace_id, v=viewer_id,
    )


async def insert_goal(conn: AsyncConnection, *, workspace_id: uuid.UUID, title: str, target_date: date | None,
                      progress: int, notes: str, created_by: uuid.UUID) -> uuid.UUID:
    gid = await fetch_val(
        conn,
        """insert into habits.learning_goals (workspace_id, title, target_date, progress_percent, notes, created_by)
           values (:w, :t, :d, :p, :n, :u) returning id""",
        w=workspace_id, t=title, d=target_date, p=progress, n=notes, u=created_by,
    )
    return uuid.UUID(str(gid))


async def update_goal(conn: AsyncConnection, goal_id: uuid.UUID, changes: dict[str, Any]) -> None:
    cols = [k for k in changes if k in {"title", "target_date", "progress_percent", "notes"}]
    if not cols:
        return
    await execute(conn, f"update habits.learning_goals set {', '.join(f'{c} = :{c}' for c in cols)} where id = :id",
                  id=goal_id, **{c: changes[c] for c in cols})


async def delete_goal(conn: AsyncConnection, goal_id: uuid.UUID) -> None:
    await execute(conn, "delete from habits.learning_goals where id = :i", i=goal_id)


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    for table in ("habit_milestones", "habit_logs", "habits", "water_logs", "settings", "reading_sessions", "books",
                  "learning_goals"):
        await execute(conn, f"delete from habits.{table} where workspace_id = :w", w=workspace_id)
