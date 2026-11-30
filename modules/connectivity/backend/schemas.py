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


class CredentialFieldOut(BaseModel):
    """Describes one app-credential field (no value)."""

    key: str
    label: str
    secret: bool
    required: bool
    help: str
    placeholder: str
    env: str


class CredentialValueOut(BaseModel):
    """Managers only. `value` is never a secret: the client id's last 4 characters or a tenant name."""

    key: str
    set: bool
    value: str | None = None


class AppCredentialsOut(BaseModel):
    """Managers only. Where the provider's app credentials come from, without any secret."""

    source: Literal["workspace", "env"] | None
    fields: list[CredentialValueOut]       # values of the source in use (workspace row, else env)
    stored: bool                           # a workspace row exists
    error: str | None = None               # e.g. the stored secret can't be decrypted any more
    updated_at: datetime | None = None
    updated_by_name: str | None = None


class ProviderSetupOut(BaseModel):
    fields: list[CredentialFieldOut]
    steps: list[str]                       # "{redirect_uri}" is a placeholder for the UI
    url: str | None


class ProviderOut(BaseModel):
    key: str
    name: str
    description: str
    icon: str
    auth: Literal["oauth", "credentials"]
    capabilities: list[str]
    configured: bool
    missing_env: list[str]          # env-var fallback hints; only filled for people who can manage connections
    connection: ConnectionOut | None
    encryption_ready: bool = True
    setup: ProviderSetupOut | None = None              # OAuth providers: what to enter and how
    app_credentials: AppCredentialsOut | None = None   # managers only


class AppCredentialsIn(Strict):
    """Field key -> value. A secret left empty/omitted keeps the stored one."""

    values: dict[str, str | None] = Field(max_length=20)


class AuthorizeIn(Strict):
    redirect_uri: str | None = Field(None, max_length=500)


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
