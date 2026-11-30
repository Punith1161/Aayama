from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt

Cadence = Literal["daily", "weekly"]
BookStatus = Literal["reading", "finished", "want"]


class HabitCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    icon: str = Field("target", max_length=40)
    color: str = Field("#6366f1", pattern=r"^#[0-9a-fA-F]{6}$")
    cadence: Cadence = "daily"
    target_per_period: StrictInt = Field(1, ge=1, le=100)


class HabitUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(None, min_length=1, max_length=80)
    icon: str | None = Field(None, max_length=40)
    color: str | None = Field(None, pattern=r"^#[0-9a-fA-F]{6}$")
    cadence: Cadence | None = None
    target_per_period: StrictInt | None = Field(None, ge=1, le=100)
    archived: bool | None = None


class CheckIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    count: StrictInt = Field(1, ge=1, le=1000)


class Habit(BaseModel):
    id: uuid.UUID
    name: str
    icon: str
    color: str
    cadence: Cadence
    target_per_period: int
    archived_at: datetime | None
    created_at: datetime
    logs: dict[date, int]           # date -> count within the requested window
    current_streak: int
    best_streak: int
    streak_unit: str
    period_progress: int
    done_today: bool
    due_today: bool


class HabitList(BaseModel):
    today: date
    items: list[Habit]


class CheckInResult(BaseModel):
    habit: Habit
    created: bool
    milestones: list[int]


class WaterDelta(BaseModel):
    model_config = ConfigDict(extra="forbid")
    log_date: date | None = None
    ml: StrictInt = Field(ge=-5000, le=5000)


class Water(BaseModel):
    log_date: date
    ml: int
    goal_ml: int
    percent: int
    history: list[dict[str, int | date]]


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    water_goal_ml: StrictInt = Field(ge=250, le=10000)


class BookCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    author: str = Field("", max_length=120)
    total_pages: StrictInt | None = Field(None, ge=1, le=100000)
    status: BookStatus = "reading"


class BookUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(None, min_length=1, max_length=200)
    author: str | None = Field(None, max_length=120)
    total_pages: StrictInt | None = Field(None, ge=1, le=100000)
    status: BookStatus | None = None


class SessionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pages: StrictInt = Field(ge=1, le=5000)
    read_on: date | None = None


class Book(BaseModel):
    id: uuid.UUID
    title: str
    author: str
    total_pages: int | None
    status: BookStatus
    pages_read: int
    progress_percent: int
    last_read_on: date | None
    finished_at: datetime | None
    created_at: datetime


class GoalCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    target_date: date | None = None
    progress_percent: StrictInt = Field(0, ge=0, le=100)
    notes: str = Field("", max_length=2000)


class GoalUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(None, min_length=1, max_length=200)
    target_date: date | None = None
    progress_percent: StrictInt | None = Field(None, ge=0, le=100)
    notes: str | None = Field(None, max_length=2000)


class Goal(BaseModel):
    id: uuid.UUID
    title: str
    target_date: date | None
    progress_percent: int
    notes: str
    created_at: datetime
    updated_at: datetime
