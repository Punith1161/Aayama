"""Public port: other modules may read note summaries without touching notes tables."""

from __future__ import annotations

import uuid
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import repository


class NotesPort(Protocol):
    async def recent(self, conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                     limit: int = 10) -> list[dict[str, Any]]: ...


class NotesPortImpl:
    async def recent(self, conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                     limit: int = 10) -> list[dict[str, Any]]:
        """Most recently edited notes the viewer may read (no content, just ids/titles/slugs)."""
        rows = await repository.list_notes(conn, workspace_id=workspace_id, viewer_id=viewer_id, q=None, tag=None,
                                           project_id=None, favourites=False, before=None, offset=0,
                                           limit=max(1, min(limit, 100)))
        return [{k: r[k] for k in ("id", "title", "slug", "project_id", "updated_at")} for r in rows]
