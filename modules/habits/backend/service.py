"""Habit use cases: authorise → repository → domain (streaks) → events → audit."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import ModuleContext, NotFound, ValidationFailed

from . import domain, repository
from .schemas import (
    Book,
    BookCreate,
    BookUpdate,
    CheckInResult,
    Goal,
    GoalCreate,
    GoalUpdate,
    Habit,
    HabitCreate,
    HabitList,
    HabitUpdate,
    SessionCreate,
    Water,
)

MAX_WINDOW_DAYS = 120


def workspace_today(ctx: ModuleContext) -> date:
    try:
        return datetime.now(ZoneInfo(ctx.workspace.timezone or "UTC")).date()
    except (ZoneInfoNotFoundError, ValueError):
        return datetime.now(ZoneInfo("UTC")).date()


def resolve_today(ctx: ModuleContext, client_today: date | None) -> date:
    """The client's local date is trusted within ±1 day of the workspace's date (timezones)."""
    ws_today = workspace_today(ctx)
    if client_today and abs((client_today - ws_today).days) <= 1:
        return client_today
    return ws_today


def habit_path(habit_id: uuid.UUID | str) -> str:
    return f"habits?habit={habit_id}"


def _view(h: dict[str, Any], all_logs: dict[date, int], today: date, window_days: int) -> Habit:
    s = domain.streaks(h["cadence"], h["target_per_period"], all_logs, today)
    since = today - timedelta(days=window_days - 1)
    return Habit(
        id=h["id"], name=h["name"], icon=h["icon"], color=h["color"], cadence=h["cadence"],
        target_per_period=h["target_per_period"], archived_at=h["archived_at"], created_at=h["created_at"],
        logs={d: n for d, n in all_logs.items() if since <= d <= today},
        current_streak=s.current, best_streak=s.best, streak_unit=s.unit,
        period_progress=domain.period_progress(h["cadence"], all_logs, today),
        done_today=all_logs.get(today, 0) >= (h["target_per_period"] if h["cadence"] == "daily" else 1),
        due_today=h["archived_at"] is None and domain.due_today(h["cadence"], h["target_per_period"], all_logs, today),
    )


async def _logs_by_habit(conn: AsyncConnection, workspace_id: uuid.UUID,
                         habit_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict[date, int]]:
    out: dict[uuid.UUID, dict[date, int]] = {h: {} for h in habit_ids}
    for r in await repository.logs_for(conn, workspace_id, habit_ids, None):
        out[r["habit_id"]][r["log_date"]] = r["count"]
    return out


async def _load(ctx: ModuleContext, habit_id: uuid.UUID) -> dict[str, Any]:
    h = await repository.get_habit(ctx.conn, ctx.workspace.id, habit_id, ctx.actor.id)
    if h is None:
        raise NotFound("Habit not found")
    return h


async def _one(ctx: ModuleContext, h: dict[str, Any], today: date, days: int = 30) -> Habit:
    logs = (await _logs_by_habit(ctx.conn, ctx.workspace.id, [h["id"]]))[h["id"]]
    return _view(h, logs, today, days)


# ------------------------------------------------------------------ habits
async def list_habits(ctx: ModuleContext, *, days: int, today: date | None, include_archived: bool) -> HabitList:
    await ctx.ensure("habit.read")
    t = resolve_today(ctx, today)
    habits = await repository.list_habits(ctx.conn, ctx.workspace.id, ctx.actor.id, include_archived)
    logs = await _logs_by_habit(ctx.conn, ctx.workspace.id, [h["id"] for h in habits])
    window = max(1, min(days, MAX_WINDOW_DAYS))
    return HabitList(today=t, items=[_view(h, logs[h["id"]], t, window) for h in habits])


async def create_habit(ctx: ModuleContext, body: HabitCreate) -> Habit:
    await ctx.ensure("habit.create")
    if body.cadence == "weekly" and body.target_per_period > 7:
        raise ValidationFailed("A weekly habit can target at most 7 days a week")
    hid = await repository.insert_habit(ctx.conn, workspace_id=ctx.workspace.id, name=body.name.strip(),
                                        icon=body.icon, color=body.color, cadence=body.cadence,
                                        target=body.target_per_period, created_by=ctx.actor.id)
    return await _one(ctx, await _load(ctx, hid), workspace_today(ctx))


async def update_habit(ctx: ModuleContext, habit_id: uuid.UUID, body: HabitUpdate) -> Habit:
    await ctx.ensure("habit.update")
    h = await _load(ctx, habit_id)
    changes = body.model_dump(exclude_unset=True)
    for k in ("name", "cadence", "target_per_period", "icon", "color"):
        if k in changes and changes[k] is None:
            raise ValidationFailed(f"{k} cannot be empty")
    if "name" in changes:
        changes["name"] = changes["name"].strip()
    cadence = changes.get("cadence", h["cadence"])
    if cadence == "weekly" and changes.get("target_per_period", h["target_per_period"]) > 7:
        raise ValidationFailed("A weekly habit can target at most 7 days a week")
    await repository.update_habit(ctx.conn, habit_id, changes)
    return await _one(ctx, await _load(ctx, habit_id), workspace_today(ctx))


async def delete_habit(ctx: ModuleContext, habit_id: uuid.UUID) -> None:
    await ctx.ensure("habit.delete")
    h = await _load(ctx, habit_id)
    await repository.delete_habit(ctx.conn, habit_id)
    await ctx.audit("habit.deleted", "habit", habit_id, {"name": h["name"]})


async def check_in(ctx: ModuleContext, habit_id: uuid.UUID, log_date: date, count: int,
                   client_today: date | None = None) -> CheckInResult:
    """Idempotent per day: repeating a check-in for the same date updates its count and emits nothing new."""
    await ctx.ensure("habit.update")
    h = await _load(ctx, habit_id)
    if h["archived_at"] is not None:
        raise ValidationFailed("Unarchive this habit to check in")
    today = resolve_today(ctx, client_today)
    if log_date > today:
        raise ValidationFailed("You can't check in for a future day")
    if (today - log_date).days > 365:
        raise ValidationFailed("Check-ins older than a year can't be changed")
    logs = (await _logs_by_habit(ctx.conn, ctx.workspace.id, [habit_id]))[habit_id]
    before = domain.streaks(h["cadence"], h["target_per_period"], logs, today)
    created = await repository.upsert_log(ctx.conn, workspace_id=ctx.workspace.id, habit_id=habit_id,
                                          log_date=log_date, count=count, created_by=ctx.actor.id)
    logs[log_date] = count
    after = domain.streaks(h["cadence"], h["target_per_period"], logs, today)
    if created:
        await ctx.publish("habit.checked_in", {
            "habit_id": str(habit_id), "name": h["name"], "title": h["name"], "log_date": log_date.isoformat(),
            "count": count, "current_streak": after.current, "streak_unit": after.unit, "path": habit_path(habit_id),
        })
    reached: list[int] = []
    if after.current_start is not None:
        for m in domain.milestones_crossed(before.current, after.current):
            if await repository.record_milestone(ctx.conn, workspace_id=ctx.workspace.id, habit_id=habit_id,
                                                 milestone=m, streak_start=after.current_start):
                reached.append(m)
                await ctx.publish("habit.streak_milestone", {
                    "habit_id": str(habit_id), "name": h["name"], "title": h["name"], "milestone": m,
                    "unit": after.unit, "streak_start": after.current_start.isoformat(), "path": habit_path(habit_id),
                })
    return CheckInResult(habit=_view(h, logs, today, 30), created=created, milestones=reached)


async def undo_check_in(ctx: ModuleContext, habit_id: uuid.UUID, log_date: date,
                        client_today: date | None = None) -> Habit:
    await ctx.ensure("habit.update")
    h = await _load(ctx, habit_id)
    await repository.delete_log(ctx.conn, habit_id, log_date)
    return await _one(ctx, h, resolve_today(ctx, client_today))


# ------------------------------------------------------------------ water
async def water(ctx: ModuleContext, on: date | None) -> Water:
    await ctx.ensure("habit.read")
    day = on or workspace_today(ctx)
    goal = await repository.water_goal(ctx.conn, ctx.workspace.id)
    hist = await repository.water_history(ctx.conn, ctx.workspace.id, ctx.actor.id, day - timedelta(days=6), day)
    ml = hist.get(day, 0)
    return Water(log_date=day, ml=ml, goal_ml=goal, percent=min(100, ml * 100 // goal),
                 history=[{"log_date": day - timedelta(days=i), "ml": hist.get(day - timedelta(days=i), 0)}
                          for i in range(6, -1, -1)])


async def add_water(ctx: ModuleContext, on: date | None, delta: int) -> Water:
    await ctx.ensure("habit.update")
    day = on or workspace_today(ctx)
    if day > workspace_today(ctx) + timedelta(days=1):
        raise ValidationFailed("You can't log water for a future day")
    if delta == 0:
        raise ValidationFailed("ml must not be zero")
    await repository.add_water(ctx.conn, ctx.workspace.id, day, delta)
    return await water(ctx, day)


async def set_water_goal(ctx: ModuleContext, goal: int) -> Water:
    await ctx.ensure("habit.update")
    await repository.set_water_goal(ctx.conn, ctx.workspace.id, goal)
    return await water(ctx, None)


# ------------------------------------------------------------------ books
def _book(r: dict[str, Any]) -> Book:
    return Book(id=r["id"], title=r["title"], author=r["author"], total_pages=r["total_pages"], status=r["status"],
                pages_read=r["pages_read"], progress_percent=100 if r["status"] == "finished"
                else domain.book_progress(r["pages_read"], r["total_pages"]),
                last_read_on=r["last_read_on"], finished_at=r["finished_at"], created_at=r["created_at"])


async def _load_book(ctx: ModuleContext, book_id: uuid.UUID) -> dict[str, Any]:
    b = await repository.get_book(ctx.conn, ctx.workspace.id, book_id, ctx.actor.id)
    if b is None:
        raise NotFound("Book not found")
    return b


async def list_books(ctx: ModuleContext, status: str | None) -> list[Book]:
    await ctx.ensure("habit.read")
    return [_book(r) for r in await repository.list_books(ctx.conn, ctx.workspace.id, ctx.actor.id, status)]


async def create_book(ctx: ModuleContext, body: BookCreate) -> Book:
    await ctx.ensure("habit.create")
    bid = await repository.insert_book(ctx.conn, workspace_id=ctx.workspace.id, title=body.title.strip(),
                                       author=body.author.strip(), total_pages=body.total_pages, status=body.status,
                                       created_by=ctx.actor.id)
    return _book(await _load_book(ctx, bid))


async def update_book(ctx: ModuleContext, book_id: uuid.UUID, body: BookUpdate) -> Book:
    await ctx.ensure("habit.update")
    await _load_book(ctx, book_id)
    changes = body.model_dump(exclude_unset=True)
    if "title" in changes and not changes["title"]:
        raise ValidationFailed("title cannot be empty")
    if "status" in changes and changes["status"] is None:
        raise ValidationFailed("status cannot be empty")
    await repository.update_book(ctx.conn, book_id, changes)
    return _book(await _load_book(ctx, book_id))


async def delete_book(ctx: ModuleContext, book_id: uuid.UUID) -> None:
    await ctx.ensure("habit.delete")
    b = await _load_book(ctx, book_id)
    await repository.delete_book(ctx.conn, book_id)
    await ctx.audit("book.deleted", "book", book_id, {"title": b["title"]})


async def log_reading(ctx: ModuleContext, book_id: uuid.UUID | None, body: SessionCreate) -> Book:
    """Log pages read. Without a book id, the most recent book being read is used. Finishes the book when
    the total is reached and moves a wish-list book to 'reading'."""
    await ctx.ensure("habit.update")
    if book_id is None:
        book_id = await repository.current_book(ctx.conn, ctx.workspace.id, ctx.actor.id)
        if book_id is None:
            raise ValidationFailed("Add a book you're reading first")
    b = await _load_book(ctx, book_id)
    day = body.read_on or workspace_today(ctx)
    if day > workspace_today(ctx) + timedelta(days=1):
        raise ValidationFailed("You can't log reading for a future day")
    await repository.add_session(ctx.conn, workspace_id=ctx.workspace.id, book_id=book_id, read_on=day,
                                 pages=body.pages)
    total_read = b["pages_read"] + body.pages
    if b["total_pages"] and total_read >= b["total_pages"] and b["status"] != "finished":
        await repository.update_book(ctx.conn, book_id, {"status": "finished"})
    elif b["status"] == "want":
        await repository.update_book(ctx.conn, book_id, {"status": "reading"})
    return _book(await _load_book(ctx, book_id))


# ------------------------------------------------------------------ learning goals
async def list_goals(ctx: ModuleContext) -> list[Goal]:
    await ctx.ensure("habit.read")
    return [Goal.model_validate(g) for g in await repository.list_goals(ctx.conn, ctx.workspace.id, ctx.actor.id)]


async def _load_goal(ctx: ModuleContext, goal_id: uuid.UUID) -> dict[str, Any]:
    g = await repository.get_goal(ctx.conn, ctx.workspace.id, goal_id, ctx.actor.id)
    if g is None:
        raise NotFound("Learning goal not found")
    return g


async def create_goal(ctx: ModuleContext, body: GoalCreate) -> Goal:
    await ctx.ensure("habit.create")
    gid = await repository.insert_goal(ctx.conn, workspace_id=ctx.workspace.id, title=body.title.strip(),
                                       target_date=body.target_date, progress=body.progress_percent,
                                       notes=body.notes.strip(), created_by=ctx.actor.id)
    return Goal.model_validate(await _load_goal(ctx, gid))


async def update_goal(ctx: ModuleContext, goal_id: uuid.UUID, body: GoalUpdate) -> Goal:
    await ctx.ensure("habit.update")
    await _load_goal(ctx, goal_id)
    changes = body.model_dump(exclude_unset=True)
    for k in ("title", "progress_percent", "notes"):
        if k in changes and changes[k] is None:
            raise ValidationFailed(f"{k} cannot be empty")
    await repository.update_goal(ctx.conn, goal_id, changes)
    return Goal.model_validate(await _load_goal(ctx, goal_id))


async def delete_goal(ctx: ModuleContext, goal_id: uuid.UUID) -> None:
    await ctx.ensure("habit.delete")
    g = await _load_goal(ctx, goal_id)
    await repository.delete_goal(ctx.conn, goal_id)
    await ctx.audit("learning_goal.deleted", "learning_goal", goal_id, {"title": g["title"]})


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor_id: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
