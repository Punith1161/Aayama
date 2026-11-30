from __future__ import annotations

import datetime as dt
import uuid
from datetime import date, datetime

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
