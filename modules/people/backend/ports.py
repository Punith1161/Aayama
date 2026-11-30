"""Public port: other modules (Mailbox, Clients, Invoices…) look up contacts without touching people tables."""

from __future__ import annotations

import uuid
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncConnection

from . import repository


class PeoplePort(Protocol):
    async def find_by_email(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                            email: str) -> dict[str, Any] | None: ...


class PeoplePortImpl:
    async def find_by_email(self, conn: AsyncConnection, workspace_id: uuid.UUID,
                            email: str) -> dict[str, Any] | None:
        """The contact with this email (case-insensitive) in the workspace, or None.
        Returns {id, full_name, email, phone, company, title, tags, avatar_url, linked_user_id}."""
        if not email or not email.strip():
            return None
        row = await repository.find_by_email(conn, workspace_id, email.strip())
        if row is None:
            return None
        keys = ("id", "full_name", "email", "phone", "company", "title", "tags", "avatar_url", "linked_user_id")
        return {k: row[k] for k in keys}
