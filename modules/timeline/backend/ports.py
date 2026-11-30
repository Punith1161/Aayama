"""Public port: other modules may read recent activity without touching timeline tables."""

from __future__ import annotations

import uuid
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import repository


class TimelinePort(Protocol):
    async def recent(self, conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                     limit: int = 10) -> list[dict[str, Any]]: ...


class TimelinePortImpl:
    async def recent(self, conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                     limit: int = 10) -> list[dict[str, Any]]:
        return await repository.list_entries(conn, workspace_id=workspace_id, viewer_id=viewer_id, limit=limit,
                                             before=None, entity_type=None, entity_id=None, project_id=None)
