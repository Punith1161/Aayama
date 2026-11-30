"""Public port: `ctx.port("worklogs")`. Other modules (e.g. invoices) read totals without touching tables."""

from __future__ import annotations

import uuid
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import repository


class WorklogsPort(Protocol):
    async def totals_for_project(self, conn: AsyncConnection, project_id: uuid.UUID) -> dict[str, int]: ...


class WorklogsPortImpl:
    async def totals_for_project(self, conn: AsyncConnection, project_id: uuid.UUID) -> dict[str, int]:
        """{"minutes": n, "billable_minutes": n} across everyone. The caller authorises project access."""
        return await repository.project_totals(conn, project_id)
