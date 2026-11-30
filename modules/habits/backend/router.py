"""Static /habits/... routes are declared before /habits/{habit_id} so they win the match."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response

from aayama_api.sdk import ModuleContext, module_context

from . import service
from .schemas import (
    Book,
    BookCreate,
    BookUpdate,
    CheckIn,
    CheckInResult,
    Goal,
    GoalCreate,
    GoalUpdate,
    Habit,
    HabitCreate,
    HabitList,
    HabitUpdate,
    SessionCreate,
    SettingsUpdate,
    Water,
    WaterDelta,
)

router = APIRouter()
ctx_dep = module_context("habits")


# ------------------------------------------------------------------ water & settings
@router.get("/habits/water", response_model=Water)
async def get_water(on: date | None = None, ctx: ModuleContext = Depends(ctx_dep)) -> Water:
    await ctx.ensure("habit.read")
    return await service.water(ctx, on)


@router.post("/habits/water", response_model=Water)
async def add_water(body: WaterDelta, ctx: ModuleContext = Depends(ctx_dep)) -> Water:
    await ctx.ensure("habit.update")
    return await service.add_water(ctx, body.log_date, body.ml)


@router.put("/habits/settings", response_model=Water)
async def settings(body: SettingsUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Water:
    await ctx.ensure("habit.update")
    return await service.set_water_goal(ctx, body.water_goal_ml)


# ------------------------------------------------------------------ books
@router.get("/habits/books", response_model=list[Book])
async def list_books(status: Literal["reading", "finished", "want"] | None = None,
                     ctx: ModuleContext = Depends(ctx_dep)) -> list[Book]:
    await ctx.ensure("habit.read")
    return await service.list_books(ctx, status)


@router.post("/habits/books", status_code=201, response_model=Book)
async def create_book(body: BookCreate, ctx: ModuleContext = Depends(ctx_dep)) -> Book:
    await ctx.ensure("habit.create")
    return await service.create_book(ctx, body)


@router.post("/habits/books/current/sessions", response_model=Book)
async def log_reading_current(body: SessionCreate, ctx: ModuleContext = Depends(ctx_dep)) -> Book:
    """Quick capture: "read 20 pages" goes to the book you're currently reading."""
    await ctx.ensure("habit.update")
    return await service.log_reading(ctx, None, body)


@router.patch("/habits/books/{book_id}", response_model=Book)
async def update_book(book_id: uuid.UUID, body: BookUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Book:
    await ctx.ensure("habit.update")
    return await service.update_book(ctx, book_id, body)


@router.delete("/habits/books/{book_id}", status_code=204)
async def delete_book(book_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("habit.delete")
    await service.delete_book(ctx, book_id)
    return Response(status_code=204)


@router.post("/habits/books/{book_id}/sessions", response_model=Book)
async def log_reading(book_id: uuid.UUID, body: SessionCreate, ctx: ModuleContext = Depends(ctx_dep)) -> Book:
    await ctx.ensure("habit.update")
    return await service.log_reading(ctx, book_id, body)


# ------------------------------------------------------------------ learning goals
@router.get("/habits/learning-goals", response_model=list[Goal])
async def list_goals(ctx: ModuleContext = Depends(ctx_dep)) -> list[Goal]:
    await ctx.ensure("habit.read")
    return await service.list_goals(ctx)


@router.post("/habits/learning-goals", status_code=201, response_model=Goal)
async def create_goal(body: GoalCreate, ctx: ModuleContext = Depends(ctx_dep)) -> Goal:
    await ctx.ensure("habit.create")
    return await service.create_goal(ctx, body)


@router.patch("/habits/learning-goals/{goal_id}", response_model=Goal)
async def update_goal(goal_id: uuid.UUID, body: GoalUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Goal:
    await ctx.ensure("habit.update")
    return await service.update_goal(ctx, goal_id, body)


@router.delete("/habits/learning-goals/{goal_id}", status_code=204)
async def delete_goal(goal_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("habit.delete")
    await service.delete_goal(ctx, goal_id)
    return Response(status_code=204)


# ------------------------------------------------------------------ habits
@router.get("/habits", response_model=HabitList)
async def list_habits(days: int = Query(30, ge=1, le=120), today: date | None = None, archived: bool = False,
                      ctx: ModuleContext = Depends(ctx_dep)) -> HabitList:
    await ctx.ensure("habit.read")
    return await service.list_habits(ctx, days=days, today=today, include_archived=archived)


@router.post("/habits", status_code=201, response_model=Habit)
async def create_habit(body: HabitCreate, ctx: ModuleContext = Depends(ctx_dep)) -> Habit:
    await ctx.ensure("habit.create")
    return await service.create_habit(ctx, body)


@router.patch("/habits/{habit_id}", response_model=Habit)
async def update_habit(habit_id: uuid.UUID, body: HabitUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Habit:
    await ctx.ensure("habit.update")
    return await service.update_habit(ctx, habit_id, body)


@router.delete("/habits/{habit_id}", status_code=204)
async def delete_habit(habit_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("habit.delete")
    await service.delete_habit(ctx, habit_id)
    return Response(status_code=204)


@router.put("/habits/{habit_id}/check-ins/{log_date}", response_model=CheckInResult)
async def check_in(habit_id: uuid.UUID, log_date: date, body: CheckIn | None = None, today: date | None = None,
                   ctx: ModuleContext = Depends(ctx_dep)) -> CheckInResult:
    """Idempotent: PUT the same day twice and you still have one check-in (count is replaced)."""
    await ctx.ensure("habit.update")
    return await service.check_in(ctx, habit_id, log_date, body.count if body else 1, today)


@router.delete("/habits/{habit_id}/check-ins/{log_date}", response_model=Habit)
async def undo_check_in(habit_id: uuid.UUID, log_date: date, today: date | None = None,
                        ctx: ModuleContext = Depends(ctx_dep)) -> Habit:
    await ctx.ensure("habit.update")
    return await service.undo_check_in(ctx, habit_id, log_date, today)
