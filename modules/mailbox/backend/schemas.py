from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Category = Literal["inbox", "important", "follow_up", "later", "archived"]
RuleField = Literal["from", "subject", "body", "folder"]
MatchType = Literal["contains", "equals"]
SyncProvider = Literal["gmail", "hostinger_mail"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MessageCreate(Strict):
    account_id: uuid.UUID | None = None
    direction: Literal["inbound", "outbound"] = "inbound"
    from_address: str = Field(min_length=1, max_length=320)
    to_addresses: list[str] = Field(default_factory=list, max_length=100)
    subject: str = Field("", max_length=500)
    body_text: str = Field("", max_length=100_000)
    received_at: datetime | None = None
    category: Category | None = None          # None → category rules decide (default inbox)
    is_read: bool = False
    project_id: uuid.UUID | None = None


class MessageUpdate(Strict):
    """Send `project_id: null` explicitly to unlink from the project (message becomes private again)."""

    category: Category | None = None
    is_read: bool | None = None
    project_id: uuid.UUID | None = None


class Message(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    account_id: uuid.UUID | None
    owner_id: uuid.UUID
    owner_name: str | None = None
    project_id: uuid.UUID | None
    project_name: str | None = None
    direction: str
    from_address: str
    to_addresses: list[str]
    subject: str
    body_text: str
    received_at: datetime
    category: Category
    is_read: bool
    is_mine: bool = False
    source: str = "manual"                    # manual | gmail | hostinger_mail
    source_folder: str | None = None
    created_at: datetime
    updated_at: datetime


class MessagePage(BaseModel):
    items: list[Message]
    next_cursor: str | None = None


class CategoryCount(BaseModel):
    category: Category
    total: int
    unread: int


class Counts(BaseModel):
    categories: list[CategoryCount]
    unread: int


class RuleCreate(Strict):
    """A rule sets a category, links to a project, or both. `folder` matches the IMAP folder / Gmail label."""

    field: RuleField
    match_type: MatchType = "contains"
    contains: str = Field(min_length=1, max_length=200)
    category: Category | None = None
    project_id: uuid.UUID | None = None
    position: int = Field(0, ge=0, le=10_000)


class RuleUpdate(Strict):
    """Send `category: null` / `project_id: null` explicitly to clear that action."""

    field: RuleField | None = None
    match_type: MatchType | None = None
    contains: str | None = Field(None, min_length=1, max_length=200)
    category: Category | None = None
    project_id: uuid.UUID | None = None
    position: int | None = Field(None, ge=0, le=10_000)


class Rule(BaseModel):
    id: uuid.UUID
    field: RuleField
    match_type: MatchType = "contains"
    contains: str
    category: Category | None
    project_id: uuid.UUID | None = None
    project_name: str | None = None
    position: int
    created_at: datetime


class ApplyRulesOut(BaseModel):
    scanned: int
    categorised: int
    linked: int


class ClientEmail(BaseModel):
    client_id: uuid.UUID
    name: str
    email: str


class AccountCreate(Strict):
    label: str = Field(min_length=1, max_length=100)
    address: str = Field(min_length=3, max_length=320)


class Account(BaseModel):
    id: uuid.UUID
    label: str
    address: str
    created_at: datetime


# --------------------------------------------------------------------------- account sync
class SyncConfigIn(Strict):
    enabled: bool = True
    folders: list[str] = Field(default_factory=list, max_length=20)    # besides INBOX
    lookback_days: int = Field(30, ge=1, le=365)


class SyncConfig(BaseModel):
    enabled: bool
    owner_id: uuid.UUID
    owner_name: str | None = None
    is_mine: bool
    folders: list[str]
    lookback_days: int
    last_synced_at: datetime | None
    last_status: str | None
    last_error: str | None
    last_count: int


class SyncAccount(BaseModel):
    provider: SyncProvider
    name: str
    connected: bool
    connection_status: str | None = None      # connectivity status: connected | error
    account_email: str | None = None
    can_manage: bool = False                  # may enable / change / run sync (workspace manager)
    sync: SyncConfig | None = None


class SyncFolder(BaseModel):
    name: str
    system: bool = False


class SyncRunOut(BaseModel):
    ok: bool
    message: str
    fetched: int
    inserted: int
    routed: int
    account: SyncAccount
