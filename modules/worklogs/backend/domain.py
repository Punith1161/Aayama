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


BLOCKER_CATEGORIES = ("client", "internal", "vendor", "technical", "other")


def blocked_days(started_on: date, resolved_on: date | None, today: date) -> int:
    """Calendar days a blocker has lasted, counting both the first and last day (open ones run to `today`)."""
    end = resolved_on or today
    return max((end - started_on).days + 1, 0)


def paused_days(ranges: list[tuple[date, date | None]], today: date) -> int:
    """Distinct calendar days covered by the paused ranges, so overlapping blockers are not double counted."""
    spans = sorted((s, e or today) for s, e in ranges if (e or today) >= s)
    total = 0
    cur_start: date | None = None
    cur_end: date | None = None
    for s, e in spans:
        if cur_end is None or s > cur_end + timedelta(days=1):
            if cur_start is not None and cur_end is not None:
                total += (cur_end - cur_start).days + 1
            cur_start, cur_end = s, e
        elif e > cur_end:
            cur_end = e
    if cur_start is not None and cur_end is not None:
        total += (cur_end - cur_start).days + 1
    return total
