"""Built-in automation actions provided by this module (declared in module.yaml `actions_provided`).

Every action handler has the signature ``(conn, workspace_id, params, event) -> dict``.
`params` are already templated and carry ``_automation_depth`` (depth of the triggering event + 1);
handlers that publish events must copy it into the payload so the engine can stop loops.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import Event, notify

from . import repository


class ActionFailed(Exception):
    """Raised by an action to record a readable `failed` run."""


def _recipient(spec: Any, ev: Event) -> uuid.UUID:
    who = str(spec or "actor").strip()
    raw: Any
    if who == "actor":
        raw = ev.actor_id
        if raw is None:
            raise ActionFailed("the event has no actor to notify")
    elif who == "assignee":
        raw = ev.payload.get("assignee_id") or ev.payload.get("assignee")
        if not raw:
            raise ActionFailed("the event payload has no assignee_id")
    else:
        raw = who
    try:
        return uuid.UUID(str(raw))
    except ValueError as exc:
        raise ActionFailed(f"recipient {who!r} is not 'actor', 'assignee' or a user id") from exc


async def notify_action(conn: AsyncConnection, workspace_id: uuid.UUID, params: dict[str, Any],
                        ev: Event) -> dict[str, Any]:
    user_id = _recipient(params.get("user"), ev)
    project_id = ev.payload.get("project_id")
    try:
        pid = uuid.UUID(str(project_id)) if project_id else None
    except ValueError:
        pid = None
    if not await repository.can_read(conn, workspace_id, pid, user_id):
        raise ActionFailed("the recipient cannot see this workspace or project")
    title = str(params.get("title") or "").strip()[:200] or ev.type
    body = str(params.get("body") or "")[:2000]
    link = None
    path = ev.payload.get("path")
    if isinstance(path, str) and path and not path.startswith(("http:", "https:", "//")):
        slug = await repository.workspace_slug(conn, workspace_id)
        link = f"/w/{slug}/{path.lstrip('/')}" if slug else None
    await notify(conn, user_id=user_id, workspace_id=workspace_id, type="automation.notify", title=title, body=body,
                 link=link)
    return {"notified": str(user_id), "title": title}


ACTIONS = {"automations.notify": notify_action}
