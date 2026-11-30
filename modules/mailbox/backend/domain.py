"""Pure mailbox rules. No framework imports."""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Any

CATEGORIES = ("inbox", "important", "follow_up", "later", "archived")
RULE_FIELDS = ("from", "subject", "body", "folder")
MATCH_TYPES = ("contains", "equals")
DEFAULT_CATEGORY = "inbox"
_ADDR = re.compile(r"^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$")


def valid_address(value: str) -> bool:
    """`a@b.co` or `Name <a@b.co>`."""
    v = value.strip()
    if not v or len(v) > 320:
        return False
    if v.endswith(">") and "<" in v:
        v = v[v.rindex("<") + 1:-1]
    return bool(_ADDR.match(v))


def _field_value(message: Mapping[str, Any], field: str) -> str:
    key = {"from": "from_address", "subject": "subject", "body": "body_text", "folder": "source_folder"}[field]
    return str(message.get(key) or "")


def rule_matches(rule: Mapping[str, Any], message: Mapping[str, Any]) -> bool:
    """`contains` (or `equals` for match_type=equals) on the rule's field, case-insensitively.
    `folder` is the IMAP folder or Gmail label the message was synced from (e.g. "INBOX.Clients.Acme")."""
    needle = str(rule.get("contains") or "").strip().lower()
    if not needle:
        return False
    value = _field_value(message, str(rule["field"])).strip().lower()
    if str(rule.get("match_type") or "contains") == "equals":
        return value == needle
    return needle in value


def matching_rule(rules: Iterable[Mapping[str, Any]], message: Mapping[str, Any]) -> Mapping[str, Any] | None:
    """First rule (in the given order) that sets a category and matches the message."""
    for rule in rules:
        if rule.get("category") and rule_matches(rule, message):
            return rule
    return None


def matching_project_rule(rules: Iterable[Mapping[str, Any]],
                          message: Mapping[str, Any]) -> Mapping[str, Any] | None:
    """First rule (in the given order) that routes to a project and matches the message."""
    for rule in rules:
        if rule.get("project_id") and rule_matches(rule, message):
            return rule
    return None


def categorise(rules: Iterable[Mapping[str, Any]], message: Mapping[str, Any]) -> str:
    rule = matching_rule(rules, message)
    return str(rule["category"]) if rule else DEFAULT_CATEGORY


def mail_path(mail_id: Any) -> str:
    return f"mailbox?mail={mail_id}"


def public_payload(mail_id: Any, *, subject: str, project_id: Any, owner_id: Any = None, **extra: Any) -> dict[str, Any]:
    """Event payloads become Timeline entries readable by everyone who can read the event's scope.
    A private (unlinked) message must not leak its subject, so the title is included only when the
    message is linked to a project (and so readable by that project's members)."""
    payload: dict[str, Any] = {"mail_id": str(mail_id), "project_id": str(project_id) if project_id else None,
                               "path": mail_path(mail_id), **extra}
    if project_id:
        payload["title"] = subject or "(no subject)"
    elif owner_id:
        # Unlinked mail is private: the Timeline shows this entry (with subject) only to the owner.
        payload["title"] = subject or "(no subject)"
        payload["_visible_to"] = str(owner_id)
    return payload
