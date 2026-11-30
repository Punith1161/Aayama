from __future__ import annotations

import uuid
from datetime import date, datetime

from pydantic import BaseModel, Field, field_validator

from .domain import Priority, Status


class PersonOut(BaseModel):
    id: uuid.UUID
    display_name: str
    avatar_url: str | None = None


class LabelOut(BaseModel):
    id: uuid.UUID
    name: str
    color: str


class SubtaskOut(BaseModel):
    id: uuid.UUID
    task_id: uuid.UUID
    title: str
    done: bool
    position: int


class DependencyOut(BaseModel):
    id: uuid.UUID
    title: str
    status: str


class TaskOut(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    project_name: str | None = None
    project_slug: str | None = None
    milestone_id: uuid.UUID | None
    milestone_title: str | None = None
    title: str
    description: str
    status: Status
    priority: Priority
    due_date: date | None
    assignee: PersonOut | None = None
    assigner: PersonOut | None = None
    assigned_at: datetime | None = None
    accepted_at: datetime | None = None
    started_at: datetime | None = None
    blocked_reason: str | None = None
    position: float
    completed_at: datetime | None
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime
    labels: list[LabelOut] = Field(default_factory=list)
    subtasks_total: int = 0
    subtasks_done: int = 0
    comment_count: int = 0
    path: str


class TaskDetail(TaskOut):
    subtasks: list[SubtaskOut] = Field(default_factory=list)
    blocked_by: list[DependencyOut] = Field(default_factory=list)
    blocking: list[DependencyOut] = Field(default_factory=list)


class TaskPage(BaseModel):
    items: list[TaskOut]
    next_cursor: str | None = None


def _clean_labels(v: list[str] | None) -> list[str] | None:
    if v is None:
        return None
    out: list[str] = []
    for raw in v:
        name = raw.strip().lstrip("#")[:40]
        if name and name.lower() not in [o.lower() for o in out]:
            out.append(name)
    return out


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field("", max_length=20000)
    status: Status = "todo"
    priority: Priority = "medium"
    due_date: date | None = None
    assignee_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None
    milestone_id: uuid.UUID | None = None
    labels: list[str] = Field(default_factory=list, max_length=20)

    @field_validator("title")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("title must not be blank")
        return v

    @field_validator("labels")
    @classmethod
    def _labels(cls, v: list[str]) -> list[str]:
        return _clean_labels(v) or []


class TaskPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=300)
    description: str | None = Field(None, max_length=20000)
    status: Status | None = None
    priority: Priority | None = None
    due_date: date | None = None
    assignee_id: uuid.UUID | None = None
    milestone_id: uuid.UUID | None = None
    labels: list[str] | None = Field(None, max_length=20)

    @field_validator("labels")
    @classmethod
    def _labels(cls, v: list[str] | None) -> list[str] | None:
        return _clean_labels(v)


class TaskMove(BaseModel):
    status: Status
    after_id: uuid.UUID | None = None     # the card that should end up directly above
    before_id: uuid.UUID | None = None    # the card that should end up directly below


class SubtaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)


class SubtaskPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=300)
    done: bool | None = None
    position: int | None = None


class CommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=10000)


class CommentOut(BaseModel):
    id: uuid.UUID
    body: str
    author: PersonOut
    created_at: datetime


class DependencyCreate(BaseModel):
    blocker_id: uuid.UUID


class MilestoneCreate(BaseModel):
    project_id: uuid.UUID
    title: str = Field(min_length=1, max_length=200)
    description: str = Field("", max_length=5000)
    due_date: date | None = None


class MilestonePatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=200)
    description: str | None = Field(None, max_length=5000)
    due_date: date | None = None
    completed: bool | None = None


class MilestoneOut(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID
    project_name: str | None = None
    project_slug: str | None = None
    title: str
    description: str
    due_date: date | None
    completed_at: datetime | None
    created_at: datetime
    updated_at: datetime
    total: int = 0
    done: int = 0
    percent: int = 0


class AssigneeOut(PersonOut):
    email: str | None = None


class TaskActionBody(BaseModel):
    """Optional reason — shown in the history and in the notification (e.g. why a task is blocked)."""
    reason: str = Field("", max_length=1000)


class BulkUpdate(BaseModel):
    """Bulk assign / reassign / status change. Only the fields sent are applied; all-or-nothing."""
    task_ids: list[uuid.UUID] = Field(min_length=1, max_length=100)
    assignee_id: uuid.UUID | None = None
    status: Status | None = None
    priority: Priority | None = None


class BulkResult(BaseModel):
    items: list[TaskOut]


class ActivityOut(BaseModel):
    id: uuid.UUID
    kind: str
    actor: PersonOut | None = None
    from_value: str | None = None
    to_value: str | None = None
    note: str = ""
    data: dict[str, object] = Field(default_factory=dict)
    created_at: datetime


class CurrentTask(BaseModel):
    id: uuid.UUID
    title: str
    started_at: datetime | None = None
    path: str


class TeamMember(BaseModel):
    user: PersonOut
    role: str | None = None
    todo: int = 0
    in_progress: int = 0
    blocked: int = 0
    done: int = 0
    done_this_week: int = 0
    open: int = 0
    overdue: int = 0
    not_accepted: int = 0
    last_activity_at: datetime | None = None
    current_task: CurrentTask | None = None


class TeamSummary(BaseModel):
    project_id: uuid.UUID
    can_view_all: bool
    week_start: date
    unassigned_open: int = 0
    members: list[TeamMember]

