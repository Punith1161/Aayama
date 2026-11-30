"""Public port. Other modules get a valid access token or connection status through
`ctx.port("connectivity")` and never touch connectivity's tables or secrets storage."""

from __future__ import annotations

import uuid
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import service
from .service import ConnectionInfo


class ConnectivityPort(Protocol):
    async def connection(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                         provider: str) -> ConnectionInfo | None: ...

    async def access_token(self, conn: AsyncConnection, workspace_id: uuid.UUID, provider: str, *,
                           force_refresh: bool = False) -> str: ...


class ConnectivityPortImpl:
    async def connection(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                         provider: str) -> ConnectionInfo | None:
        """Non-secret connection details (status, account, provider settings such as `drive_id`), or None."""
        return await service.connection_info(conn, workspace_id, provider)

    async def access_token(self, conn: AsyncConnection, workspace_id: uuid.UUID, provider: str, *,
                           force_refresh: bool = False) -> str:
        """A currently valid OAuth access token (refreshed automatically when it is about to expire).
        Raises a 409 `connection-unavailable` domain error when the provider is not connected/usable."""
        return await service.access_token(conn, workspace_id, provider, force_refresh=force_refresh)
