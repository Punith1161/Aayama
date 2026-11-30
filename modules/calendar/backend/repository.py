"""The only place calendar SQL lives. Every read filters with core.can_read_entity."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

_EVENT_COLS = """e.id, e.workspace_id, e.project_id, e.title, e.description, e.agenda, e.kind, e.starts_at,
  e.ends_at, e.all_day, e.location, e.created_by, e.created_at, e.updated_at,
  (select count(*) from calendar.event_attendees a where a.event_id = e.id) as attendee_count,
  (select a.response from calendar.event_attendees a where a.event_id = e.id and a.user_id = :viewer_id) as my_response"""

_EDITABLE = ("title", "description", "agenda", "kind", "starts_at", "ends_at", "all_day", "location", "project_id")


# ------------------------------------------------------------------ events
async def insert_event(conn: AsyncConnection, *, workspace_id: uuid.UUID, created_by: uuid.UUID,
                       values: dict[str, Any]) -> uuid.UUID:
    new_id = await fetch_val(
        conn,
        """insert into calendar.events (workspace_id, project_id, title, description, agenda, kind, starts_at, ends_at,
             all_day, location, created_by)
           values (:w, :project_id, :title, :description, :agenda, :kind, :starts_at, :ends_at, :all_day, :location, :u)
           returning id""",
        w=workspace_id, u=created_by, **{k: values[k] for k in _EDITABLE},
    )
    return uuid.UUID(str(new_id))


async def get_event(conn: AsyncConnection, workspace_id: uuid.UUID, event_id: uuid.UUID,
                    viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_EVENT_COLS} from calendar.events e
            where e.id = :id and e.workspace_id = :w and core.can_read_entity(e.workspace_id, e.project_id, :viewer_id)""",
        id=event_id, w=workspace_id, viewer_id=viewer_id,
    )


async def get_event_unfiltered(conn: AsyncConnection, workspace_id: uuid.UUID,
                               event_id: uuid.UUID) -> dict[str, Any] | None:
    """Existence + project lookup for writes; the caller authorises with ctx.ensure before using it."""
    return await fetch_one(
        conn, "select * from calendar.events where id = :id and workspace_id = :w", id=event_id, w=workspace_id,
    )


async def update_event(conn: AsyncConnection, event_id: uuid.UUID, changes: dict[str, Any]) -> None:
    cols = [k for k in changes if k in _EDITABLE]
    if not cols:
        return
    sets = ", ".join(f"{c} = :{c}" for c in cols)
    await execute(conn, f"update calendar.events set {sets} where id = :id", id=event_id,
                  **{c: changes[c] for c in cols})


async def delete_event(conn: AsyncConnection, event_id: uuid.UUID) -> None:
    await execute(conn, "delete from calendar.events where id = :id", id=event_id)


async def list_events(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                      start: datetime | None, end: datetime | None, project_id: uuid.UUID | None,
                      kind: str | None, mine: bool, after: tuple[datetime, uuid.UUID] | None,
                      limit: int) -> list[dict[str, Any]]:
    """Events overlapping [start, end), ordered by start time. Cursor = (starts_at, id)."""
    return await fetch_all(
        conn,
        f"""select {_EVENT_COLS} from calendar.events e
            where e.workspace_id = :w and core.can_read_entity(e.workspace_id, e.project_id, :viewer_id)
              and (cast(:s as timestamptz) is null or e.ends_at > cast(:s as timestamptz)
                   or (e.ends_at = e.starts_at and e.starts_at >= cast(:s as timestamptz)))
              and (cast(:e as timestamptz) is null or e.starts_at < cast(:e as timestamptz))
              and (cast(:pid as uuid) is null or e.project_id = :pid)
              and (cast(:kind as text) is null or e.kind = :kind)
              and (not :mine or e.created_by = :viewer_id or exists (
                     select 1 from calendar.event_attendees a where a.event_id = e.id and a.user_id = :viewer_id))
              and (cast(:at as timestamptz) is null
                   or (e.starts_at, e.id) > (cast(:at as timestamptz), cast(:ai as uuid)))
            order by e.starts_at, e.id limit :n""",
        w=workspace_id, viewer_id=viewer_id, s=start, e=end, pid=project_id, kind=kind, mine=mine,
        at=after[0] if after else None, ai=after[1] if after else None, n=limit,
    )


# ------------------------------------------------------------------ attendees
async def list_attendees(conn: AsyncConnection, event_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select a.id, a.user_id, coalesce(a.email, u.email) as email, u.display_name, u.avatar_url, a.response
           from calendar.event_attendees a left join core.users u on u.id = a.user_id
           where a.event_id = :e order by a.created_at, a.id""",
        e=event_id,
    )


async def get_attendee(conn: AsyncConnection, event_id: uuid.UUID, attendee_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, "select * from calendar.event_attendees where id = :a and event_id = :e",
                           a=attendee_id, e=event_id)


async def add_attendee(conn: AsyncConnection, *, workspace_id: uuid.UUID, event_id: uuid.UUID,
                       user_id: uuid.UUID | None, email: str | None, response: str = "pending") -> uuid.UUID | None:
    """Returns the new id, or None when the person is already invited."""
    if user_id is not None:
        sql = """insert into calendar.event_attendees (workspace_id, event_id, user_id, response)
                 values (:w, :e, :u, :r)
                 on conflict (event_id, user_id) where user_id is not null do nothing returning id"""
    else:
        sql = """insert into calendar.event_attendees (workspace_id, event_id, email, response)
                 values (:w, :e, :m, :r)
                 on conflict (event_id, lower(email)) where user_id is null and email is not null do nothing
                 returning id"""
    new_id = await fetch_val(conn, sql, w=workspace_id, e=event_id, u=user_id, m=email, r=response)
    return uuid.UUID(str(new_id)) if new_id else None


async def set_response(conn: AsyncConnection, attendee_id: uuid.UUID, response: str) -> None:
    await execute(conn, "update calendar.event_attendees set response = :r where id = :a", r=response, a=attendee_id)


async def remove_attendee(conn: AsyncConnection, attendee_id: uuid.UUID) -> None:
    await execute(conn, "delete from calendar.event_attendees where id = :a", a=attendee_id)


async def is_invitable(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                       user_id: uuid.UUID) -> bool:
    """Attendees given by user id must be able to see the event (workspace member or project member)."""
    return bool(await fetch_val(conn, "select core.can_read_entity(:w, cast(:p as uuid), :u)",
                                w=workspace_id, p=project_id, u=user_id))


# ------------------------------------------------------------------ action items
async def insert_action_item(conn: AsyncConnection, *, workspace_id: uuid.UUID, event_id: uuid.UUID, title: str,
                             assignee_id: uuid.UUID | None, due_date: date | None,
                             created_by: uuid.UUID) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into calendar.action_items (workspace_id, event_id, title, assignee_id, due_date, created_by)
           values (:w, :e, :t, :a, :d, :u) returning id, title, assignee_id, due_date""",
        w=workspace_id, e=event_id, t=title, a=assignee_id, d=due_date, u=created_by,
    )
    assert row is not None
    return row


async def list_action_items(conn: AsyncConnection, event_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select i.id, i.event_id, i.title, i.assignee_id, u.display_name as assignee_name, i.due_date, i.created_at
           from calendar.action_items i left join core.users u on u.id = i.assignee_id
           where i.event_id = :e order by i.created_at, i.id""",
        e=event_id,
    )


async def get_action_item(conn: AsyncConnection, event_id: uuid.UUID, item_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, "select * from calendar.action_items where id = :i and event_id = :e",
                           i=item_id, e=event_id)


async def delete_action_item(conn: AsyncConnection, item_id: uuid.UUID) -> None:
    await execute(conn, "delete from calendar.action_items where id = :i", i=item_id)


# ------------------------------------------------------------------ links, search, purge
async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select e.id, e.workspace_id, e.project_id, e.title, e.kind, e.starts_at, e.all_day
           from calendar.events e
           where e.workspace_id = :w and e.id = any(:ids) and core.can_read_entity(e.workspace_id, e.project_id, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    return await fetch_all(
        conn,
        """select e.id, e.workspace_id, e.project_id, e.title, e.kind, e.starts_at, e.all_day
           from calendar.events e
           where e.workspace_id = any(:ws) and core.can_read_entity(e.workspace_id, e.project_id, :v)
             and (e.title ilike :q or e.location ilike :q or e.description ilike :q)
           order by abs(extract(epoch from e.starts_at - now())), e.id limit :n""",
        ws=workspace_ids, v=viewer_id, q=like, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from calendar.action_items where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from calendar.event_attendees where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from calendar.events where workspace_id = :w", w=workspace_id)
