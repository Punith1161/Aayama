"""Public port: other modules (e.g. Invoices) read clients through this, never through clients.* tables.

Fetch it with `ctx.port("clients")`. Returned dicts are a public contract:
    {id: UUID, name: str, email: str, currency: str (ISO 4217), payment_terms_days: int, billing_address: str}
"""

from __future__ import annotations

import uuid
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import domain, repository


class ClientsPort(Protocol):
    async def get_client(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                         client_id: uuid.UUID) -> dict[str, Any] | None: ...

    async def get_clients(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                          client_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict[str, Any]]: ...

    async def list_clients(self, conn: AsyncConnection, workspace_id: uuid.UUID, *, viewer_id: uuid.UUID | None = None,
                           q: str | None = None, include_archived: bool = False,
                           limit: int = 100) -> list[dict[str, Any]]: ...


class ClientsPortImpl:
    async def get_client(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                         client_id: uuid.UUID) -> dict[str, Any] | None:
        """A client of this workspace (archived ones included, so existing invoices still resolve), or None."""
        row = await repository.get_client(conn, workspace_id, client_id)
        return domain.port_view(row) if row else None

    async def get_clients(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                          client_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict[str, Any]]:
        """Batch lookup (archived included): {client_id: client}. Unknown ids are simply absent."""
        if not client_ids:
            return {}
        rows = await repository.port_get_many(conn, workspace_id, list(set(client_ids)))
        return {uuid.UUID(str(r["id"])): domain.port_view(r) for r in rows}

    async def list_clients(self, conn: AsyncConnection, workspace_id: uuid.UUID, *, viewer_id: uuid.UUID | None = None,
                           q: str | None = None, include_archived: bool = False,
                           limit: int = 100) -> list[dict[str, Any]]:
        """Clients ordered by name. Pass `viewer_id` to restrict to what that user may read."""
        rows = await repository.port_list(conn, workspace_id=workspace_id, viewer_id=viewer_id, q=q,
                                          include_archived=include_archived, limit=max(1, min(limit, 500)))
        return [domain.port_view(r) for r in rows]
