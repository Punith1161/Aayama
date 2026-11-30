"""Money as integer minor units + ISO currency. Never floats."""

from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

MINOR_UNITS = {"JPY": 0, "KRW": 0, "BHD": 3, "KWD": 3, "OMR": 3}


class Money(BaseModel):
    amount_minor: int = Field(description="Amount in minor units (paise, cents)")
    currency: str = Field(min_length=3, max_length=3)

    @field_validator("currency")
    @classmethod
    def _upper(cls, v: str) -> str:
        if not v.isalpha():
            raise ValueError("currency must be an ISO 4217 code")
        return v.upper()

    def __add__(self, other: Money) -> Money:
        if other.currency != self.currency:
            raise ValueError("cannot add different currencies")
        return Money(amount_minor=self.amount_minor + other.amount_minor, currency=self.currency)

    @property
    def exponent(self) -> int:
        return MINOR_UNITS.get(self.currency, 2)
