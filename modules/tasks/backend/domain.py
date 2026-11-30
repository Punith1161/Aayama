"""Pure task rules — no framework or database imports."""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

Status = Literal["todo", "in_progress", "blocked", "done"]
Priority = Literal["low", "medium", "high", "urgent"]
DueFilter = Literal["overdue", "today", "today_or_overdue", "soon", "none"]
Action = Literal["start", "pause", "block", "done", "reopen"]

STATUSES: tuple[str, ...] = ("todo", "in_progress", "blocked", "done")
PRIORITIES: tuple[str, ...] = ("low", "medium", "high", "urgent")

PRIORITY_RANK: dict[str, int] = {"urgent": 0, "high": 1, "medium": 2, "low": 3}
STATUS_LABEL: dict[str, str] = {"todo": "To do", "in_progress": "In progress", "blocked": "Blocked", "done": "Done"}

# Work actions on a task ("Start", "Pause", "Block", "Done", "Reopen") → target status.
ACTION_STATUS: dict[str, str] = {"start": "in_progress", "pause": "todo", "block": "blocked", "done": "done",
                                 "reopen": "todo"}

POSITION_STEP = 1024.0
MIN_GAP = 1e-6


def task_path(task_id: object) -> str:
    """Deep link relative to /w/{ws}/ — opens the task drawer."""
    return f"tasks?task={task_id}"


def milestone_path(project_slug: str | None, milestone_id: object) -> str:
    if project_slug:
        return f"projects/{project_slug}/milestones?milestone={milestone_id}"
    return f"tasks?milestone={milestone_id}"


def position_between(after: float | None, before: float | None, column_max: float | None) -> float | None:
    """Fractional position for a card dropped after `after` and before `before`.

    Returns None when the gap is too small and the column must be renumbered first.
    """
    if after is not None and before is not None:
        if before - after < MIN_GAP:
            return None
        return (after + before) / 2
    if after is not None:
        return after + POSITION_STEP
    if before is not None:
        return before - POSITION_STEP
    return (column_max or 0.0) + POSITION_STEP


def completed_at_for(old_status: str | None, new_status: str, old_completed: datetime | None,
                     now: datetime) -> datetime | None:
    if new_status != "done":
        return None
    if old_status == "done" and old_completed is not None:
        return old_completed
    return now


def today_in(tz: str | None) -> date:
    try:
        zone = ZoneInfo(tz or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        zone = ZoneInfo("UTC")
    return datetime.now(zone).date()


def due_window(kind: str | None, today: date) -> tuple[date | None, date | None, bool]:
    """(from, to, require_open) for a `due` filter. Dates are inclusive."""
    if kind == "overdue":
        return None, today - timedelta(days=1), True
    if kind == "today":
        return today, today, False
    if kind == "today_or_overdue":
        return None, today, True
    if kind == "soon":
        return today, today + timedelta(days=7), True
    return None, None, False


def status_change_verb(old: str | None, new: str) -> str:
    """Human verb for the history timeline / notifications: "started", "paused", "blocked", "completed"…"""
    if new == "in_progress":
        return "resumed" if old == "blocked" else "started"
    if new == "blocked":
        return "blocked"
    if new == "done":
        return "completed"
    if old == "done":
        return "reopened"
    if old in ("in_progress", "blocked"):
        return "paused"
    return f"moved to {STATUS_LABEL.get(new, new)}"


_MENTION = re.compile(r"(?<![\w.@])@([A-Za-z0-9][\w.\-]*)")


def mention_tokens(body: str) -> set[str]:
    """`@asha`, `@asha.rao`, `@AshaRao` → {"asha", "asha.rao", "asharao"} (lower-case, trailing dots dropped)."""
    return {m.group(1).rstrip(".-").lower() for m in _MENTION.finditer(body or "") if m.group(1).rstrip(".-")}


def person_handles(display_name: str | None, email: str | None) -> set[str]:
    """Handles someone can be @mentioned by: full name without spaces, first name, e-mail local part."""
    out: set[str] = set()
    name = (display_name or "").strip().lower()
    if name:
        out.add(re.sub(r"\s+", "", name))
        out.add(name.split()[0])
    if email and "@" in email:
        out.add(email.split("@", 1)[0].lower())
    return {h for h in out if h}


def my_tasks_order(due: date | None, priority: str) -> tuple[date, int]:
    """Sort key for "My tasks": earliest due first (no due date last), then priority."""
    return (due or date(9999, 12, 31), PRIORITY_RANK.get(priority, 9))
