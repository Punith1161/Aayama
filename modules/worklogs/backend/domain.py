"""Pure worklog rules."""

from __future__ import annotations

from datetime import date, timedelta


def week_start(d: date) -> date:
    """Monday of the ISO week containing `d`."""
    return d - timedelta(days=d.weekday())


def format_minutes(minutes: int) -> str:
    h, m = divmod(minutes, 60)
    if h and m:
        return f"{h}h {m}m"
    return f"{h}h" if h else f"{m}m"


def log_title(minutes: int, task_title: str | None, note: str) -> str:
    what = task_title or (note.strip()[:60] if note.strip() else None)
    return f"{format_minutes(minutes)} on {what}" if what else format_minutes(minutes)


def timesheet_path(work_date: date) -> str:
    return f"time?week={week_start(work_date).isoformat()}"
