from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PersonCreate(Strict):
    full_name: str = Field(min_length=1, max_length=200)
    email: str | None = Field(None, max_length=320)
    phone: str = Field("", max_length=50)
    company: str = Field("", max_length=200)
    title: str = Field("", max_length=200)
    tags: list[str] = Field(default_factory=list, max_length=50)
    notes: str = Field("", max_length=5000)
    avatar_url: str | None = Field(None, max_length=2000)
    linked_user_id: uuid.UUID | None = None


class PersonUpdate(Strict):
    full_name: str | None = Field(None, min_length=1, max_length=200)
    email: str | None = Field(None, max_length=320)
    phone: str | None = Field(None, max_length=50)
    company: str | None = Field(None, max_length=200)
    title: str | None = Field(None, max_length=200)
    tags: list[str] | None = Field(None, max_length=50)
    notes: str | None = Field(None, max_length=5000)
    avatar_url: str | None = Field(None, max_length=2000)
    linked_user_id: uuid.UUID | None = None


class Person(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    full_name: str
    email: str | None
    phone: str
    company: str
    title: str
    tags: list[str]
    notes: str
    avatar_url: str | None
    linked_user_id: uuid.UUID | None
    linked_user_name: str | None = None
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime


class PersonPage(BaseModel):
    items: list[Person]
    next_cursor: str | None = None


class ImportRequest(Strict):
    """Rows parsed client-side from CSV. Rows are loosely typed so each bad row is reported, not the batch."""

    rows: list[dict[str, Any]] = Field(min_length=1, max_length=1000)


class RowError(BaseModel):
    row: int            # 1-based position in `rows`
    field: str
    message: str


class ImportResult(BaseModel):
    created: int
    ids: list[uuid.UUID]
    errors: list[RowError]


class TagCount(BaseModel):
    tag: str
    count: int
