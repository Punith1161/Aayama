"""Request/response models. Money crosses the wire as integer minor units only (StrictInt)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from . import domain

Kind = Literal["income", "expense", "transfer"]
AccountKind = Literal["cash", "bank", "card", "wallet"]
# Strict: 450 is accepted; 4.5, "4.5", "450" and true are rejected with 422.
AmountMinor = Annotated[StrictInt, Field(gt=0, le=10**15, description="Amount in minor units (paise, cents)")]


class _Currency(BaseModel):
    @field_validator("currency", mode="before", check_fields=False)
    @classmethod
    def _currency(cls, v: object) -> object:
        if v is None:
            return v
        if not isinstance(v, str):
            raise ValueError("currency must be a 3-letter ISO 4217 code")
        return domain.normalise_currency(v)


class TransactionCreate(_Currency):
    model_config = ConfigDict(extra="forbid")
    kind: Kind
    amount_minor: AmountMinor
    currency: str | None = None            # defaults to the workspace currency
    category: str = Field("", max_length=40)
    account_id: uuid.UUID | None = None
    to_account_id: uuid.UUID | None = None
    occurred_on: date | None = None        # defaults to today in the workspace timezone
    note: str = Field("", max_length=500)
    project_id: uuid.UUID | None = None


class TransactionUpdate(_Currency):
    model_config = ConfigDict(extra="forbid")
    kind: Kind | None = None
    amount_minor: AmountMinor | None = None
    currency: str | None = None
    category: str | None = Field(None, max_length=40)
    account_id: uuid.UUID | None = None
    to_account_id: uuid.UUID | None = None
    occurred_on: date | None = None
    note: str | None = Field(None, max_length=500)
    project_id: uuid.UUID | None = None


class Transaction(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None
    kind: Kind
    amount_minor: int
    currency: str
    category: str
    account_id: uuid.UUID | None
    account_name: str | None = None
    to_account_id: uuid.UUID | None
    occurred_on: date
    note: str
    source_ref: str | None
    created_by: uuid.UUID | None
    created_at: datetime
    updated_at: datetime
    running_net_minor: int | None = None   # net (income − expense) up to and including this row, same currency


class Totals(BaseModel):
    currency: str
    income_minor: int
    expense_minor: int
    net_minor: int
    count: int


class TransactionPage(BaseModel):
    items: list[Transaction]
    next_cursor: str | None = None
    totals: list[Totals]


class AccountCreate(_Currency):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=60)
    kind: AccountKind = "cash"
    currency: str | None = None


class AccountUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(None, min_length=1, max_length=60)
    kind: AccountKind | None = None
    archived: bool | None = None


class Account(BaseModel):
    id: uuid.UUID
    name: str
    kind: AccountKind
    currency: str
    archived_at: datetime | None


class CategoryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=40)
    kind: Literal["income", "expense"]
    color: str = Field("#64748b", pattern=r"^#[0-9a-fA-F]{6}$")


class Category(BaseModel):
    id: uuid.UUID
    name: str
    kind: Literal["income", "expense"]
    color: str


class Meta(BaseModel):
    currency: str
    today: date
    categories: list[Category]
    accounts: list[Account]


class BudgetUpsert(_Currency):
    model_config = ConfigDict(extra="forbid")
    category: str = Field(min_length=1, max_length=40)
    month: str = Field(pattern=r"^\d{4}-\d{2}$")
    amount_minor: AmountMinor
    currency: str | None = None


class Budget(BaseModel):
    id: uuid.UUID
    category: str
    period_month: date
    amount_minor: int
    currency: str
    spent_minor: int
    percent: int
    over: bool
    exceeded_at: datetime | None


class CategorySpend(BaseModel):
    category: str
    amount_minor: int


class TrendPoint(BaseModel):
    month: date
    income_minor: int
    expense_minor: int


class Summary(BaseModel):
    month: date
    currency: str
    income_minor: int
    expense_minor: int
    net_minor: int
    today_expense_minor: int
    by_category: list[CategorySpend]
    trend: list[TrendPoint]


class Export(BaseModel):
    filename: str
    content_type: str = "text/csv"
    content: str
