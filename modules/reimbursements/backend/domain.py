"""Claim status rules. Pure functions, no framework imports."""

from __future__ import annotations

STATUSES = ("draft", "submitted", "approved", "rejected", "paid")

# action -> statuses it may start from, and the status it produces
TRANSITIONS: dict[str, tuple[frozenset[str], str]] = {
    "submit": (frozenset({"draft", "rejected"}), "submitted"),
    "approve": (frozenset({"submitted"}), "approved"),
    "reject": (frozenset({"submitted"}), "rejected"),
    "pay": (frozenset({"approved"}), "paid"),
}

EDITABLE = frozenset({"draft", "rejected"})        # claimant may change details
RECEIPT_EDITABLE = frozenset({"draft", "rejected", "submitted"})
DELETABLE = frozenset({"draft"})

ISO_CURRENCY_LEN = 3


class TransitionError(ValueError):
    pass


def next_status(current: str, action: str) -> str:
    allowed, target = TRANSITIONS[action]
    if current not in allowed:
        raise TransitionError(f"Cannot {action} a claim that is {current}")
    return target


def receipt_bucket() -> str:
    return "receipts"
