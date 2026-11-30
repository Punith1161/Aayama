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
