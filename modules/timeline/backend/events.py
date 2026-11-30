"""Consumes every event ("*") and projects it into timeline entries."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import Event

from . import domain, repository


async def on_any_event(conn: AsyncConnection, ev: Event) -> None:
    if ev.workspace_id is None or ev.type in domain.SKIP:
        return
    summary, icon = domain.describe(ev.type, ev.payload)
    entity_type, entity_id = domain.entity_ref(ev.type, ev.payload)
    await repository.insert_entry(
        conn, workspace_id=ev.workspace_id, project_id=ev.payload.get("project_id"), event_id=ev.id,
        event_type=ev.key, entity_type=entity_type, entity_id=entity_id, actor_id=ev.actor_id, summary=summary,
        icon=icon, path=ev.payload.get("path"), data={k: v for k, v in ev.payload.items() if k in ("title", "name")},
        occurred_at=ev.occurred_at, visible_to=domain.visible_to(ev.payload),
    )
