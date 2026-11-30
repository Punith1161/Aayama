"""Public port: read-only invoice facts for other modules (e.g. a client's outstanding balance)."""

from __future__ import annotations

import uuid
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import repository


class InvoicesPort(Protocol):
    async def outstanding_for_client(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                                     client_id: uuid.UUID) -> list[dict[str, Any]]: ...


class InvoicesPortImpl:
    async def outstanding_for_client(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                                     client_id: uuid.UUID) -> list[dict[str, Any]]:
        """[{currency, outstanding_minor, overdue_minor}] across sent/overdue invoices of one client."""
        rows = await repository.outstanding_for_client(conn, workspace_id, client_id)
        return [{"currency": r["currency"].strip(), "outstanding_minor": int(r["outstanding_minor"]),
                 "overdue_minor": int(r["overdue_minor"])} for r in rows]
