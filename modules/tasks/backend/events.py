"""Consumed events. Handlers run in their own transaction after the producer commits."""

from __future__ import annotations

import logging
import uuid
from datetime import date

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import Event

from . import repository, service

log = logging.getLogger("aayama.tasks")


def _uuid(v: object) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(v)) if v else None
    except ValueError:
        return None


async def on_action_item(conn: AsyncConnection, ev: Event) -> None:
    """meeting.action_item_created@1 → a task, exactly once per event (source_event_id is unique).

    Payload contract (Calendar): {item_id, meeting_id, title, assignee_id|null, due_date|null, project_id|null}.
    """
    if ev.workspace_id is None:
        return
    p = ev.payload
    title = str(p.get("title") or "").strip()[:300]
    if not title:
        return
    project_id = _uuid(p.get("project_id"))
    if project_id is not None and await repository.project_in_workspace(conn, ev.workspace_id, project_id) is None:
        project_id = None
    assignee_id = _uuid(p.get("assignee_id"))
    if assignee_id is not None and not await repository.can_user_read(conn, ev.workspace_id, project_id, assignee_id):
        assignee_id = None   # never assign to someone who could not see the task
    due: date | None = None
    if p.get("due_date"):
        try:
            due = date.fromisoformat(str(p["due_date"])[:10])
        except ValueError:
            due = None
    actor = ev.actor_id or await repository.workspace_owner(conn, ev.workspace_id)
    if actor is None:
        return
    meeting = p.get("meeting_id")
    description = f"Action item from a meeting (meeting {meeting})." if meeting else "Action item from a meeting."
    row = await service.create_task_record(
        conn, ev.workspace_id, actor, title=title, description=description, due_date=due, assignee_id=assignee_id,
        project_id=project_id, source_event_id=ev.id, trace_id=ev.trace_id,
    )
    if row is None:
        log.info("action item already converted", extra={"event_id": str(ev.id)})


async def on_worklog_logged(conn: AsyncConnection, ev: Event) -> None:
    """worklog.logged@1 → a "logged 45m" entry in the task's history (once per event).

    Payload contract (Worklogs): {worklog_id, user_id, task_id|null, project_id|null, minutes, work_date, note?}.
    Totals are not kept here — the drawer reads them from the Worklogs API so edits/deletes stay correct.
    """
    task_id = _uuid(ev.payload.get("task_id"))
    if ev.workspace_id is None or task_id is None:
        return
    row = await repository.get_task(conn, ev.workspace_id, task_id, None)
    if row is None:
        return
    try:
        minutes = int(ev.payload.get("minutes") or 0)
    except (TypeError, ValueError):
        minutes = 0
    if minutes <= 0:
        return
    await repository.insert_activity(
        conn, workspace_id=ev.workspace_id, task_id=task_id, project_id=row["project_id"],
        actor_id=_uuid(ev.payload.get("user_id")) or ev.actor_id, kind="time_logged", to_value=str(minutes),
        data={"minutes": minutes, "work_date": ev.payload.get("work_date"),
              "worklog_id": ev.payload.get("worklog_id")},
        source_event_id=ev.id,
    )
