"""Automations module — public index. Other code may import only from here."""

from __future__ import annotations

import uuid

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import BackendModule

from . import repository
from .actions import ACTIONS
from .events import on_any_event
from .ports import AutomationsPort, AutomationsPortImpl
from .router import router


async def _purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)


module = BackendModule(
    router=router,
    port=AutomationsPortImpl(),
    event_handlers={"*": on_any_event},
    actions=dict(ACTIONS),
    on_purge=_purge,
)

__all__ = ["AutomationsPort", "module"]
