from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FolderCreate(Strict):
    name: str = Field(min_length=1, max_length=200)
    parent_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None


class FolderUpdate(Strict):
    """Partial update. Send `parent_id: null` explicitly to move a folder to the root."""

    name: str | None = Field(None, min_length=1, max_length=200)
    parent_id: uuid.UUID | None = None


class Folder(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    parent_id: uuid.UUID | None
    name: str
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime


class UploadRequest(Strict):
    name: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(min_length=1, max_length=200)
    size_bytes: int
    folder_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None


class DocumentUpdate(Strict):
    """Rename and/or move. Send `folder_id: null` explicitly to move to the root."""

    name: str | None = Field(None, min_length=1, max_length=255)
    folder_id: uuid.UUID | None = None


class Document(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    folder_id: uuid.UUID | None
    name: str
    mime_type: str
    size_bytes: int
    status: Literal["pending", "ready", "failed"]
    scan_status: Literal["pending", "clean", "infected", "skipped"]
    uploaded_by: uuid.UUID
    uploader_name: str | None = None
    created_at: datetime
    updated_at: datetime


class UploadTarget(BaseModel):
    url: str
    token: str | None
    path: str
    expires_in: int


class UploadTicket(BaseModel):
    document: Document
    upload: UploadTarget


class DownloadLink(BaseModel):
    url: str
    expires_in: int


class DocumentPage(BaseModel):
    items: list[Document]
    next_cursor: str | None = None
