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


# --------------------------------------------------------------------------- OneDrive (project files)
class OneDriveFolderRef(BaseModel):
    path: str
    web_url: str | None


class OneDriveStatus(BaseModel):
    connected: bool
    account: str | None = None
    message: str | None = None
    folder: OneDriveFolderRef | None = None


class DriveItem(BaseModel):
    id: str
    name: str
    kind: Literal["folder", "file"]
    size: int | None = None
    mime_type: str | None = None
    child_count: int | None = None
    modified_at: datetime | None = None
    modified_by: str | None = None
    web_url: str | None = None


class Crumb(BaseModel):
    id: str
    name: str


class DriveListing(BaseModel):
    folder: Crumb
    breadcrumbs: list[Crumb]
    items: list[DriveItem]
    root: OneDriveFolderRef


class DriveFolderCreate(Strict):
    name: str = Field(min_length=1, max_length=200)
    parent_id: str | None = Field(None, max_length=200)


class DriveUploadRequest(Strict):
    name: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(min_length=1, max_length=200)
    size_bytes: int
    parent_id: str | None = Field(None, max_length=200)


class DriveReplaceRequest(Strict):
    mime_type: str = Field(min_length=1, max_length=200)
    size_bytes: int


class DriveUploadSession(BaseModel):
    """Pre-authenticated, single-file OneDrive upload URL. The browser PUTs byte ranges to it."""

    upload_url: str
    expires_at: datetime | None
    chunk_size: int


class DriveRename(Strict):
    name: str = Field(min_length=1, max_length=255)


class DriveLink(BaseModel):
    url: str
    kind: Literal["image", "embed", "download", "none"] = "download"
