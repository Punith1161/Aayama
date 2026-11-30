from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NoteCreate(_Strict):
    title: str = Field("", max_length=200)
    content: dict[str, Any] | None = None       # TipTap JSON; validated server-side
    project_id: uuid.UUID | None = None
    tags: list[str] = Field(default_factory=list, max_length=20)


class NoteUpdate(_Strict):
    title: str | None = Field(None, max_length=200)
    content: dict[str, Any] | None = None
    slug: str | None = Field(None, min_length=1, max_length=64)
    project_id: uuid.UUID | None = None
    tags: list[str] | None = Field(None, max_length=20)


class NoteSummary(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    title: str
    slug: str
    excerpt: str
    tags: list[str]
    is_favourite: bool
    created_by: uuid.UUID
    updated_by: uuid.UUID | None
    updated_by_name: str | None
    created_at: datetime
    updated_at: datetime


class Note(NoteSummary):
    content: dict[str, Any]
    redirected: bool = False


class NotePage(BaseModel):
    items: list[NoteSummary]
    next_cursor: str | None = None


class FavouriteState(BaseModel):
    note_id: uuid.UUID
    is_favourite: bool
