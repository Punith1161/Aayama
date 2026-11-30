"""Public port: other modules may look up documents without touching documents tables."""

from __future__ import annotations

import uuid
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import EntitySummary

from . import service


class DocumentsPort(Protocol):
    async def summaries(self, conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                        viewer_id: uuid.UUID) -> list[EntitySummary]: ...


class DocumentsPortImpl:
    async def summaries(self, conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                        viewer_id: uuid.UUID) -> list[EntitySummary]:
        """Ready, non-deleted documents among `ids` that `viewer_id` may read."""
        return await service.resolve_documents(conn, workspace_id, ids, viewer_id)
