"""Turn any domain event into a human sentence. Pure functions, no framework imports."""

from __future__ import annotations

from typing import Any

# Optional per-event wording; everything else uses the generic "<verb> <entity> “title”" form.
PHRASES: dict[str, str] = {
    "workspace.created": "created this workspace",
    "meeting.action_item_created": "added action item “{title}”",
    "workspace.module_enabled": "enabled the {module} module",
    "workspace.module_disabled": "disabled the {module} module",
    "project.created": "created project “{name}”",
    "project.status_changed": "moved “{name}” to {to}",
    "project.member_added": "added a member to a project as {role}",
    "project.owner_changed": "transferred project ownership",
    "project.deleted": "deleted a project",
    "blocker.raised": "raised blocker “{title}”",
    "blocker.resolved": "resolved blocker “{title}”",
    "link.created": "linked a {source_type} to a {target_type}",
}

ICONS = {
    "task": "check-square", "project": "folder-kanban", "meeting": "calendar", "event": "calendar", "note": "notebook",
    "invoice": "receipt", "transaction": "wallet", "document": "file-text", "workspace": "settings", "link": "link",
    "habit": "target", "worklog": "timer", "mail": "mail", "client": "users", "person": "users", "expense": "wallet",
    "reimbursement": "banknote", "whiteboard": "pen-tool", "milestone": "milestone", "rule": "workflow", "blocker": "octagon-alert",
}

def visible_to(payload: dict[str, Any]) -> str | None:
    """Owner-private events set `_visible_to` (user id); everyone else never sees the entry."""
    v = payload.get("_visible_to")
    return str(v) if v else None


SKIP = {"org.member_joined", "org.invitation_created"}


class _Safe(dict[str, Any]):
    def __missing__(self, key: str) -> str:
        return "…"


def describe(event_type: str, payload: dict[str, Any]) -> tuple[str, str]:
    """Return (summary, icon)."""
    entity, _, verb = event_type.partition(".")
    icon = ICONS.get(entity, "activity")
    if event_type in PHRASES:
        return PHRASES[event_type].format_map(_Safe(payload)), icon
    title = payload.get("title") or payload.get("name") or payload.get("number")
    words = verb.replace("_", " ")
    noun = entity.replace("_", " ")
    return (f"{words} {noun} “{title}”" if title else f"{words} a {noun}"), icon


def entity_ref(event_type: str, payload: dict[str, Any]) -> tuple[str | None, str | None]:
    entity = event_type.split(".", 1)[0]
    for key in (f"{entity}_id", "id", "entity_id"):
        if payload.get(key):
            return entity, str(payload[key])
    return None, None
