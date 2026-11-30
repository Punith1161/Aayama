"""Pure task rules — no framework or database imports."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

Status = Literal["todo", "in_progress", "blocked", "done"]
Priority = Literal["low", "medium", "high", "urgent"]
DueFilter = Literal["overdue", "today", "today_or_overdue", "soon", "none"]

STATUSES: tuple[str, ...] = ("todo", "in_progress", "blocked", "done")
PRIORITIES: tuple[str, ...] = ("low", "medium", "high", "urgent")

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
