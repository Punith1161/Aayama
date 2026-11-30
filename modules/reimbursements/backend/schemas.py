from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

Status = Literal["draft", "submitted", "approved", "rejected", "paid"]
AmountMinor = Annotated[StrictInt, Field(gt=0, le=10**15, description="Amount in minor units")]


def _currency(v: object) -> object:
    if v is None:
        return v
    if not isinstance(v, str) or len(v.strip()) != 3 or not v.strip().isalpha():
        raise ValueError("currency must be a 3-letter ISO 4217 code")
    return v.strip().upper()


class _CurrencyField(BaseModel):
    @field_validator("currency", mode="before", check_fields=False)
    @classmethod
    def _cur(cls, v: object) -> object:
        return _currency(v)


class ClaimCreate(_CurrencyField):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    amount_minor: AmountMinor
    currency: str | None = None
    category: str = Field("", max_length=40)
    spent_on: date
    notes: str = Field("", max_length=2000)
    project_id: uuid.UUID | None = None
    submit: bool = False


class ClaimUpdate(_CurrencyField):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(None, min_length=1, max_length=200)
    amount_minor: AmountMinor | None = None
    currency: str | None = None
    category: str | None = Field(None, max_length=40)
    spent_on: date | None = None
    notes: str | None = Field(None, max_length=2000)
    project_id: uuid.UUID | None = None


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str = Field("", max_length=1000)


class ReceiptUploadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(min_length=1, max_length=200)
    mime_type: str = Field(min_length=3, max_length=100)
    size_bytes: StrictInt


class ReceiptUpload(BaseModel):
    url: str
    path: str
    token: str | None
    expires_in: int


class ReceiptLink(BaseModel):
    url: str
    filename: str | None
    mime_type: str | None


class Person(BaseModel):
    id: uuid.UUID
    display_name: str
    avatar_url: str | None = None


class Claim(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    project_name: str | None = None
    claimant: Person
    title: str
    amount_minor: int
    currency: str
    category: str
    spent_on: date
    notes: str
    status: Status
    submitted_at: datetime | None
    decided_by: Person | None
    decided_at: datetime | None
    decision_note: str
    paid_at: datetime | None
    transaction_id: uuid.UUID | None
    has_receipt: bool
    receipt_name: str | None
    created_at: datetime
    updated_at: datetime
    can_approve: bool = False
    can_pay: bool = False
    can_edit: bool = False


class ClaimPage(BaseModel):
    items: list[Claim]
    next_cursor: str | None = None


class PendingSummary(BaseModel):
    awaiting_my_approval: int
    awaiting_payment: int
    my_pending: int
    my_pending_minor: int
    currency: str
