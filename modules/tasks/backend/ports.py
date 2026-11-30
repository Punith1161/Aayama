"""Public port. Other modules call `ctx.port("tasks")` and never touch tasks tables."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import ValidationFailed

from . import domain, repository, service


def _public(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"], "workspace_id": row["workspace_id"], "project_id": row["project_id"],
        "milestone_id": row["milestone_id"], "title": row["title"], "status": row["status"],
        "priority": row["priority"], "due_date": row["due_date"], "assignee_id": row["assignee_id"],
        "completed_at": row["completed_at"], "path": domain.task_path(row["id"]),
    }


class TasksPort(Protocol):
    async def get_task(self, conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID,
                       viewer_id: uuid.UUID | None = None) -> dict[str, Any] | None: ...

    async def list_for_project(self, conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID,
                               viewer_id: uuid.UUID, open_only: bool = False) -> list[dict[str, Any]]: ...

    async def create_task(self, conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID, *, title: str,
                          project_id: uuid.UUID | None = None, assignee_id: uuid.UUID | None = None,
                          due_date: date | None = None, description: str = "",
                          priority: str = "medium") -> dict[str, Any]: ...


class TasksPortImpl:
    """Returned dicts: {id, workspace_id, project_id, milestone_id, title, status, priority, due_date,
    assignee_id, completed_at, path}. With `viewer_id`, only tasks that viewer can read are returned."""

    async def get_task(self, conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID,
                       viewer_id: uuid.UUID | None = None) -> dict[str, Any] | None:
        row = await repository.get_task(conn, workspace_id, task_id, viewer_id)
        return _public(row) if row else None

    async def list_for_project(self, conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID,
                               viewer_id: uuid.UUID, open_only: bool = False) -> list[dict[str, Any]]:
        rows = await repository.list_tasks(conn, workspace_id, viewer_id,
                                           repository.TaskFilters(project_id=project_id, open_only=open_only),
                                           sort="position", after=None, limit=1000)
        return [_public(r) for r in rows]

    async def create_task(self, conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID, *, title: str,
                          project_id: uuid.UUID | None = None, assignee_id: uuid.UUID | None = None,
                          due_date: date | None = None, description: str = "",
                          priority: str = "medium") -> dict[str, Any]:
        """Creates as `actor_id` (the caller must already have authorised the action)."""
        if priority not in domain.PRIORITIES:
            raise ValidationFailed(f"Unknown priority {priority!r}")
        if not title.strip():
            raise ValidationFailed("title must not be blank")
        row = await service.create_task_record(conn, workspace_id, actor_id, title=title[:300], project_id=project_id,
                                               assignee_id=assignee_id, due_date=due_date, description=description,
                                               priority=priority)
        assert row is not None
        return _public(row)
