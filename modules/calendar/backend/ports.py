"""Public port: other modules may read upcoming events without touching calendar tables."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import repository


class CalendarPort(Protocol):
    async def events_between(self, conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                             start: datetime, end: datetime, limit: int = 50) -> list[dict[str, Any]]: ...


class CalendarPortImpl:
    async def events_between(self, conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                             start: datetime, end: datetime, limit: int = 50) -> list[dict[str, Any]]:
        """Events the viewer may see that overlap [start, end), ordered by start time."""
        return await repository.list_events(conn, workspace_id=workspace_id, viewer_id=viewer_id, start=start,
                                            end=end, project_id=None, kind=None, mine=False, after=None,
                                            limit=max(1, min(limit, 500)))
