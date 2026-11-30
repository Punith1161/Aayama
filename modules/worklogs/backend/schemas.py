from __future__ import annotations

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
