"""Public port: other modules record money movements without touching money tables.

    tx_id = await ctx.port("money").record_transaction(conn, ws_id, actor_id, "expense", 45000, "INR",
                                                       "Travel", date.today(), "Taxi", "reimbursement:<id>")
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import service


class MoneyPort(Protocol):
    async def record_transaction(self, conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID | None,
                                 kind: str, amount_minor: int, currency: str, category: str, occurred_on: date,
                                 note: str, source_ref: str | None, *,
                                 project_id: uuid.UUID | None = None) -> uuid.UUID: ...


class MoneyPortImpl:
    async def record_transaction(self, conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID | None,
                                 kind: str, amount_minor: int, currency: str, category: str, occurred_on: date,
                                 note: str, source_ref: str | None, *,
                                 project_id: uuid.UUID | None = None) -> uuid.UUID:
        """Records a transaction (publishing transaction.recorded@1) and returns its id. Idempotent on
        `source_ref`: repeating a call with the same ref returns the existing id and changes nothing.
        The caller is responsible for authorisation."""
        tx_id, _ = await service.record(
            conn, workspace_id=workspace_id, actor_id=actor_id, kind=kind, amount_minor=amount_minor,
            currency=currency, category=category, occurred_on=occurred_on, note=note, source_ref=source_ref,
            project_id=project_id,
        )
        return tx_id
