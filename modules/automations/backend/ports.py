"""Public port: other modules may ask how many rules exist for a trigger without touching automations tables."""

from __future__ import annotations

import uuid
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import repository


class AutomationsPort(Protocol):
    async def enabled_rule_count(self, conn: AsyncConnection, workspace_id: uuid.UUID, trigger_type: str) -> int: ...


class AutomationsPortImpl:
    async def enabled_rule_count(self, conn: AsyncConnection, workspace_id: uuid.UUID, trigger_type: str) -> int:
        return len(await repository.enabled_rules_for(conn, workspace_id=workspace_id, trigger_type=trigger_type))
