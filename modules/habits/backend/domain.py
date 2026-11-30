"""Streak maths and other pure habit rules. No framework imports.

Daily habit:  a day counts when its check-in count reaches `target_per_period` (times per day).
Weekly habit: an ISO week (Monday–Sunday) counts when at least `target_per_period` distinct days have a
              check-in. Streak units are weeks.

The current streak may end in the current period *or* the previous one: today (or this week) is still
in progress, so not having checked in yet does not break the streak.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, timedelta

MILESTONES = (7, 30, 100)
CADENCES = ("daily", "weekly")


@dataclass(frozen=True)
class Streak:
    current: int
    best: int
    unit: str                    # "day" | "week"
    current_start: date | None   # first period of the current run (dedupes milestone events)


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def done_periods(cadence: str, target: int, logs: Mapping[date, int]) -> set[date]:
    """Period keys (the day, or the week's Monday) that met the target."""
    target = max(1, target)
    if cadence == "daily":
        return {d for d, n in logs.items() if n >= target}
    days_per_week: dict[date, int] = {}
    for d, n in logs.items():
        if n > 0:
            days_per_week[week_start(d)] = days_per_week.get(week_start(d), 0) + 1
    return {w for w, n in days_per_week.items() if n >= target}


def streaks(cadence: str, target: int, logs: Mapping[date, int], today: date) -> Streak:
    step = timedelta(days=1 if cadence == "daily" else 7)
    unit = "day" if cadence == "daily" else "week"
    done = done_periods(cadence, target, logs)
    current_period = today if cadence == "daily" else week_start(today)

    # current run: ends now, or ends in the previous period while the current one is in progress
    cursor = current_period if current_period in done else current_period - step
    current, start = 0, None
    while cursor in done:
        current += 1
        start = cursor
        cursor -= step

    best, run, prev = 0, 0, None
    for p in sorted(done):
        if p > current_period:
            continue  # future-dated logs never count
        run = run + 1 if prev is not None and p - prev == step else 1
        best = max(best, run)
        prev = p
    return Streak(current=current, best=max(best, current), unit=unit, current_start=start)


def milestones_crossed(before: int, after: int) -> list[int]:
    return [m for m in MILESTONES if before < m <= after]


def period_progress(cadence: str, logs: Mapping[date, int], today: date) -> int:
    """Check-ins counted towards the current period: today's count, or distinct days this week."""
    if cadence == "daily":
        return logs.get(today, 0)
    ws = week_start(today)
    return sum(1 for d, n in logs.items() if n > 0 and ws <= d <= today)


def due_today(cadence: str, target: int, logs: Mapping[date, int], today: date) -> bool:
    """Daily: not yet done today. Weekly: the week's target isn't met yet and today has no check-in."""
    if cadence == "daily":
        return logs.get(today, 0) < max(1, target)
    return period_progress(cadence, logs, today) < max(1, target) and logs.get(today, 0) == 0


def book_progress(pages_read: int, total_pages: int | None) -> int:
    if not total_pages:
        return 0
    return min(100, (pages_read * 100) // total_pages)
