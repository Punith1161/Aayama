from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Kind = Literal["event", "meeting"]
Response = Literal["pending", "accepted", "declined", "tentative"]

_EMAIL_MAX = 254


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _aware(v: datetime | None) -> datetime | None:
    if v is not None and v.tzinfo is None:
        raise ValueError("timestamps must include a timezone offset (send UTC, e.g. 2026-12-01T09:00:00Z)")
    return v


class AttendeeIn(_Strict):
    user_id: uuid.UUID | None = None
    email: str | None = Field(None, max_length=_EMAIL_MAX)

    @field_validator("email")
    @classmethod
    def _email(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip().lower()
        local, at, domain = v.partition("@")
        if not at or not local or "." not in domain or " " in v:
            raise ValueError("invalid email address")
        return v

    @model_validator(mode="after")
    def _one(self) -> AttendeeIn:
        if (self.user_id is None) == (self.email is None):
            raise ValueError("give exactly one of user_id or email")
        return self


class EventCreate(_Strict):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field("", max_length=10_000)
    agenda: str = Field("", max_length=20_000)
    kind: Kind = "event"
    starts_at: datetime
    ends_at: datetime | None = None
    all_day: bool = False
    location: str = Field("", max_length=300)
    project_id: uuid.UUID | None = None
    attendees: list[AttendeeIn] = Field(default_factory=list, max_length=200)

    @field_validator("starts_at", "ends_at")
    @classmethod
    def _tz(cls, v: datetime | None) -> datetime | None:
        return _aware(v)

    @field_validator("title")
    @classmethod
    def _title(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("title is required")
        return v


class EventUpdate(_Strict):
    title: str | None = Field(None, min_length=1, max_length=200)
    description: str | None = Field(None, max_length=10_000)
    agenda: str | None = Field(None, max_length=20_000)
    kind: Kind | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    all_day: bool | None = None
    location: str | None = Field(None, max_length=300)
    project_id: uuid.UUID | None = None

    @field_validator("starts_at", "ends_at")
    @classmethod
    def _tz(cls, v: datetime | None) -> datetime | None:
        return _aware(v)


class AttendeeResponseUpdate(_Strict):
    response: Response


class ActionItemCreate(_Strict):
    title: str = Field(min_length=1, max_length=300)
    assignee_id: uuid.UUID | None = None
    due_date: date | None = None

    @field_validator("title")
    @classmethod
    def _title(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("title is required")
        return v


class Attendee(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID | None
    email: str | None
    display_name: str | None
    avatar_url: str | None
    response: Response


class ActionItem(BaseModel):
    id: uuid.UUID
    event_id: uuid.UUID
    title: str
    assignee_id: uuid.UUID | None
    assignee_name: str | None
    due_date: date | None
    created_at: datetime


class Event(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    title: str
    description: str
    agenda: str
    kind: Kind
    starts_at: datetime
    ends_at: datetime
    all_day: bool
    location: str
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime
    attendee_count: int = 0
    my_response: Response | None = None
    # The row's version, as sent in the ETag header of GET /events/{id}. List items carry it too so a
    # client can PATCH (drag to move/resize) with If-Match against exactly the version it rendered.
    etag: str | None = None


class EventDetail(Event):
    attendees: list[Attendee] = Field(default_factory=list)
    action_items: list[ActionItem] = Field(default_factory=list)


class EventPage(BaseModel):
    items: list[Event]
    next_cursor: str | None = None
