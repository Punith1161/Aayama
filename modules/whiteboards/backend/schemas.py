from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BoardCreate(Strict):
    title: str = Field(min_length=1, max_length=200)
    project_id: uuid.UUID | None = None


class BoardPatch(Strict):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    project_id: uuid.UUID | None = None


class SnapshotPut(Strict):
    snapshot: dict[str, Any]
    thumbnail_svg: str | None = None


class BoardSummary(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    title: str
    revision: int
    thumbnail_svg: str | None
    created_by: uuid.UUID
    updated_by: uuid.UUID | None
    updated_by_name: str | None = None
    created_at: datetime
    updated_at: datetime


class Board(BoardSummary):
    snapshot: dict[str, Any]


class BoardPage(BaseModel):
    items: list[BoardSummary]
    next_cursor: str | None = None


class SaveResult(BaseModel):
    revision: int
    updated_at: datetime | None = None
