from __future__ import annotations

import datetime as dt
import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field


class PersonOut(BaseModel):
    id: uuid.UUID
    display_name: str
    avatar_url: str | None = None


class WorklogOut(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    user: PersonOut
    task_id: uuid.UUID | None
    task_title: str | None = None
    project_id: uuid.UUID | None
    project_name: str | None = None
    work_date: date
    minutes: int
    note: str
    billable: bool
    created_at: datetime
    updated_at: datetime


class WorklogPage(BaseModel):
    items: list[WorklogOut]
    next_cursor: str | None = None
    total_minutes: int = 0


class WorklogCreate(BaseModel):
    task_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None
    work_date: date
    minutes: int = Field(gt=0, le=1440)
    note: str = Field("", max_length=2000)
    billable: bool = False


class WorklogPatch(BaseModel):
    task_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None
    work_date: date | None = None
    minutes: int | None = Field(None, gt=0, le=1440)
    note: str | None = Field(None, max_length=2000)
    billable: bool | None = None


class MemberTotal(BaseModel):
    user: PersonOut
    minutes: int
    billable_minutes: int


class ProjectTotals(BaseModel):
    project_id: uuid.UUID
    minutes: int
    billable_minutes: int
    members: list[MemberTotal]


# --- Work log (diary) -------------------------------------------------------------------------------

class DiaryEntryOut(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    user: PersonOut
    project_id: uuid.UUID | None
    project_name: str | None = None
    task_id: uuid.UUID | None
    task_title: str | None = None
    log_date: date
    body: str
    minutes: int | None
    created_at: datetime
    updated_at: datetime


class DiaryPage(BaseModel):
    items: list[DiaryEntryOut]
    next_cursor: str | None = None


class DiaryCreate(BaseModel):
    log_date: date
    body: str = Field(min_length=1, max_length=10000)
    minutes: int | None = Field(None, ge=1, le=1440)
    project_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None


class DiaryPatch(BaseModel):
    log_date: date | None = None
    body: str | None = Field(None, min_length=1, max_length=10000)
    minutes: int | None = Field(None, ge=1, le=1440)
    project_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None


class DiaryDaySummary(BaseModel):
    date: dt.date
    entries: int
    minutes: int


class DiarySummary(BaseModel):
    date_from: date
    date_to: date
    days: list[DiaryDaySummary]
    total_entries: int
    total_minutes: int


class DiaryDay(BaseModel):
    date: dt.date
    entries: list[DiaryEntryOut]
    entry_minutes: int
    # The day's recorded activity: the time you logged that day (timesheet entries).
    activity: list[WorklogOut]
    activity_minutes: int


# --- Project blockers -------------------------------------------------------------------------------

BlockerCategory = Literal["client", "internal", "vendor", "technical", "other"]


class BlockerOut(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID
    title: str
    category: BlockerCategory
    details: str | None
    started_on: date
    resolved_on: date | None
    pauses_work: bool
    status: Literal["open", "resolved"]
    days: int
    raised_by: PersonOut
    resolved_by: PersonOut | None = None
    created_at: datetime
    updated_at: datetime


class BlockerSummary(BaseModel):
    open: int
    resolved: int
    paused_days: int          # distinct days the project was paused (overlaps counted once)
    open_paused_days: int     # of those, days of blockers that are still open
    longest_days: int


class BlockerList(BaseModel):
    items: list[BlockerOut]
    summary: BlockerSummary


class BlockerCreate(BaseModel):
    project_id: uuid.UUID
    title: str = Field(min_length=1, max_length=200)
    category: BlockerCategory = "other"
    details: str | None = Field(None, max_length=5000)
    started_on: date
    resolved_on: date | None = None
    pauses_work: bool = True


class BlockerPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=200)
    category: BlockerCategory | None = None
    details: str | None = Field(None, max_length=5000)
    started_on: date | None = None
    resolved_on: date | None = None
    pauses_work: bool | None = None
