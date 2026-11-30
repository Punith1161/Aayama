from __future__ import annotations

import uuid
from datetime import datetime

from aayama_api.sdk import ModuleContext, clamp_limit, decode_cursor, encode_cursor

from . import repository
from .schemas import Entry, EntryPage


async def list_entries(ctx: ModuleContext, *, limit: int | None, cursor: str | None, entity_type: str | None,
                       entity_id: uuid.UUID | None, project_id: uuid.UUID | None) -> EntryPage:
    await ctx.ensure("timeline.read", project_id=project_id)
    n = clamp_limit(limit, default=30, maximum=100)
    before = decode_cursor(cursor)
    rows = await repository.list_entries(
        ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, limit=n + 1,
        before=(datetime.fromisoformat(before[0]), uuid.UUID(before[1])) if before else None, entity_type=entity_type, entity_id=entity_id,
        project_id=project_id,
    )
    items = [Entry.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(items[-1].occurred_at, items[-1].id) if len(rows) > n else None
    return EntryPage(items=items, next_cursor=nxt)
