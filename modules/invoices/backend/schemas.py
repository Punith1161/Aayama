from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import domain

Status = Literal["draft", "sent", "paid", "overdue", "void"]


def _currency(v: str | None) -> str | None:
    if v is None:
        return v
    v = v.upper()
    if len(v) != 3 or not v.isalpha():
        raise ValueError("currency must be a 3-letter ISO 4217 code")
    return v


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ItemIn(_Strict):
    description: str = Field(min_length=1, max_length=1000)
    quantity: Decimal = Field(gt=0, le=Decimal("999999999.999"))
    unit_price_minor: int = Field(ge=0, le=10**15)
    tax_rate_bp: int = Field(0, ge=0, le=10_000)

    @field_validator("quantity")
    @classmethod
    def _qty(cls, v: Decimal) -> Decimal:
        return domain.normalise_quantity(v)


class InvoiceCreate(_Strict):
    client_id: uuid.UUID
    project_id: uuid.UUID | None = None
    issue_date: date | None = None           # defaults to today in the workspace timezone
    due_date: date | None = None             # defaults to issue_date + client's payment terms
    currency: str | None = None              # defaults to the client's currency
    notes: str = Field("", max_length=10000)
    items: list[ItemIn] = Field(default_factory=list, max_length=200)

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        return _currency(v)


class InvoicePatch(_Strict):
    """Drafts only. `items`, when present, replaces the full list in the given order."""

    client_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None
    issue_date: date | None = None
    due_date: date | None = None
    currency: str | None = None
    notes: str | None = Field(None, max_length=10000)
    items: list[ItemIn] | None = Field(None, max_length=200)

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        return _currency(v)


class MarkPaid(_Strict):
    paid_on: date | None = None


class Item(BaseModel):
    id: uuid.UUID
    position: int
    description: str
    quantity: Decimal
    unit_price_minor: int
    tax_rate_bp: int
    line_total_minor: int


class ClientRef(BaseModel):
    id: uuid.UUID
    name: str
    email: str = ""
    billing_address: str = ""


class Invoice(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    number: str
    client_id: uuid.UUID
    client: ClientRef | None = None
    project_id: uuid.UUID | None
    status: Status
    issue_date: date
    due_date: date
    currency: str
    subtotal_minor: int
    tax_minor: int
    total_minor: int
    notes: str
    sent_at: datetime | None
    paid_on: date | None
    voided_at: datetime | None
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime

    @field_validator("currency", mode="before")
    @classmethod
    def _strip(cls, v: str) -> str:
        return v.strip()


class InvoiceDetail(Invoice):
    items: list[Item] = Field(default_factory=list)
    allowed_transitions: list[str] = Field(default_factory=list)


class InvoicePage(BaseModel):
    items: list[Invoice]
    next_cursor: str | None = None


class CurrencyTotals(BaseModel):
    currency: str
    outstanding_minor: int
    outstanding_count: int
    overdue_minor: int
    overdue_count: int


class Summary(BaseModel):
    totals: list[CurrencyTotals]
    attention: list[Invoice]              # sent/overdue invoices due today or earlier
    today: date


class ClientOption(BaseModel):
    id: uuid.UUID
    name: str
    currency: str
    payment_terms_days: int
