"""Public port: other modules may read mail summaries the viewer is allowed to see."""

from __future__ import annotations

import uuid
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import EntitySummary

from . import service


class MailboxPort(Protocol):
    async def summaries(self, conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                        viewer_id: uuid.UUID) -> list[EntitySummary]: ...


class MailboxPortImpl:
    async def summaries(self, conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                        viewer_id: uuid.UUID) -> list[EntitySummary]:
        """Messages among `ids` visible to `viewer_id` (own messages, or ones linked to a readable project)."""
        return await service.resolve_mail(conn, workspace_id, ids, viewer_id)
