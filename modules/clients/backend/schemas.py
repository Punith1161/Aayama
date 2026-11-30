from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _currency(v: str | None) -> str | None:
    if v is None:
        return v
    v = v.strip().upper()
    if len(v) != 3 or not v.isalpha():
        raise ValueError("currency must be a 3-letter ISO 4217 code")
    return v


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ContactIn(_Strict):
    name: str = Field(min_length=1, max_length=200)
    email: str = Field("", max_length=320)
    phone: str = Field("", max_length=50)
    role: str = Field("", max_length=100)


class ContactPatch(_Strict):
    name: str | None = Field(None, min_length=1, max_length=200)
    email: str | None = Field(None, max_length=320)
    phone: str | None = Field(None, max_length=50)
    role: str | None = Field(None, max_length=100)


class ClientCreate(_Strict):
    name: str = Field(min_length=1, max_length=200)
    company: str = Field("", max_length=200)
    email: str = Field("", max_length=320)
    phone: str = Field("", max_length=50)
    billing_address: str = Field("", max_length=2000)
    tax_id: str = Field("", max_length=64)
    currency: str | None = None                       # defaults to the workspace currency
    default_rate_minor: int | None = Field(None, ge=0)
    payment_terms_days: int = Field(15, ge=0, le=365)
    notes: str = Field("", max_length=10000)
    contacts: list[ContactIn] = Field(default_factory=list, max_length=50)

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        return _currency(v)


class ClientPatch(_Strict):
    name: str | None = Field(None, min_length=1, max_length=200)
    company: str | None = Field(None, max_length=200)
    email: str | None = Field(None, max_length=320)
    phone: str | None = Field(None, max_length=50)
    billing_address: str | None = Field(None, max_length=2000)
    tax_id: str | None = Field(None, max_length=64)
    currency: str | None = None
    default_rate_minor: int | None = Field(None, ge=0)
    payment_terms_days: int | None = Field(None, ge=0, le=365)
    notes: str | None = Field(None, max_length=10000)
    archived: bool | None = None

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        return _currency(v)


class Contact(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    name: str
    email: str
    phone: str
    role: str
    created_at: datetime


class Client(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    company: str
    email: str
    phone: str
    billing_address: str
    tax_id: str
    currency: str
    default_rate_minor: int | None
    payment_terms_days: int
    notes: str
    archived_at: datetime | None
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime
    contact_count: int = 0

    @field_validator("currency", mode="before")
    @classmethod
    def _strip(cls, v: str) -> str:
        return v.strip()


class ClientDetail(Client):
    contacts: list[Contact] = Field(default_factory=list)


class ClientPage(BaseModel):
    items: list[Client]
    next_cursor: str | None = None
