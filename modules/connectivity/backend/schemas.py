from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ConnectionOut(BaseModel):
    """Public view of a connection. Never carries a token or password."""

    status: Literal["connected", "error"]
    account_email: str | None
    account_name: str | None
    scopes: list[str]
    last_verified_at: datetime | None
    last_error: str | None
    connected_by: uuid.UUID | None
    connected_by_name: str | None = None
    connected_at: datetime
    details: dict[str, str | int | None] = Field(default_factory=dict)


class ProviderOut(BaseModel):
    key: str
    name: str
    description: str
    icon: str
    auth: Literal["oauth", "credentials"]
    capabilities: list[str]
    configured: bool
    missing_env: list[str]          # only filled for people who can manage connections
    connection: ConnectionOut | None


class AuthorizeOut(BaseModel):
    authorization_url: str
    expires_in: int


class CallbackIn(Strict):
    state: str = Field(min_length=10, max_length=300)
    code: str | None = Field(None, max_length=4000)
    error: str | None = Field(None, max_length=200)
    error_description: str | None = Field(None, max_length=1000)


class CallbackOut(BaseModel):
    provider: str
    provider_name: str
    workspace_slug: str
    connected: bool
    message: str


class CredentialsIn(Strict):
    email: EmailStr
    password: str = Field(min_length=1, max_length=500)
    imap_host: str | None = Field(None, max_length=253)
    imap_port: int | None = Field(None, ge=1, le=65535)
    smtp_host: str | None = Field(None, max_length=253)
    smtp_port: int | None = Field(None, ge=1, le=65535)


class TestOut(BaseModel):
    ok: bool
    message: str
    provider: ProviderOut
