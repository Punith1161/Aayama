"""Audit log writer. Role changes, module changes, join-code events, ownership
transfers and deletions must call `audit()` in the same transaction as the change."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.db import as_json, execute


async def audit(
    conn: AsyncConnection,
    *,
    action: str,
    entity_type: str,
    entity_id: uuid.UUID | None,
    actor_id: uuid.UUID | None,
    workspace_id: uuid.UUID | None = None,
    org_id: uuid.UUID | None = None,
    data: dict[str, Any] | None = None,
    ip: str | None = None,
) -> None:
    await execute(
        conn,
        """insert into core.audit_log (org_id, workspace_id, actor_id, action, entity_type, entity_id, data, ip)
           values (:o, :w, :a, :act, :et, :eid, cast(:d as jsonb), cast(:ip as inet))""",
        o=org_id, w=workspace_id, a=actor_id, act=action, et=entity_type, eid=entity_id,
        d=as_json(data or {}), ip=ip,
    )


async def notify(
    conn: AsyncConnection,
    *,
    user_id: uuid.UUID,
    type: str,
    title: str,
    body: str = "",
    link: str | None = None,
    workspace_id: uuid.UUID | None = None,
    actor_id: uuid.UUID | None = None,
) -> None:
    """In-app notification. Delivery to other channels is a Strategy added later.

    `actor_id` is who caused it; nobody is ever notified about their own action (skipped when equal).
    """
    if actor_id is not None and actor_id == user_id:
        return
    await execute(
        conn,
        """insert into core.notifications (user_id, workspace_id, type, title, body, link, actor_id)
           values (:u, :w, :t, :ti, :b, :l, :a)""",
        u=user_id, w=workspace_id, t=type, ti=title, b=body, l=link, a=actor_id,
    )
