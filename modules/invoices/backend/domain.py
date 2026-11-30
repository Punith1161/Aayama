"""Pure invoice rules: numbering, money arithmetic, status transitions. No framework imports.

Money is always integer minor units. Quantities are decimals with up to 3 places; every multiplication
that can produce a fraction of a minor unit is rounded explicitly, half-up (away from zero on .5).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

STATUSES = ("draft", "sent", "paid", "overdue", "void")
OPEN_STATUSES = ("sent", "overdue")          # awaiting payment

TRANSITIONS: dict[str, frozenset[str]] = {
    "draft": frozenset({"sent", "void"}),
    "sent": frozenset({"paid", "overdue", "void"}),
    "overdue": frozenset({"paid", "void"}),
    "paid": frozenset(),
    "void": frozenset(),
}

# Event emitted when an invoice enters a status.
STATUS_EVENTS = {"sent": "invoice.sent", "paid": "invoice.paid", "overdue": "invoice.overdue", "void": "invoice.voided"}

QTY_STEP = Decimal("0.001")
BP_DENOMINATOR = Decimal(10_000)


class TransitionError(ValueError):
    pass


def can_transition(current: str, target: str) -> bool:
    return target in TRANSITIONS.get(current, frozenset())


def ensure_transition(current: str, target: str) -> None:
    if not can_transition(current, target):
        raise TransitionError(f"An invoice can't go from {current} to {target}")


def is_editable(status: str) -> bool:
    return status == "draft"


def round_half_up(value: Decimal) -> int:
    return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def normalise_quantity(q: Decimal | int | str) -> Decimal:
    d = Decimal(str(q))
    if d != d.quantize(QTY_STEP):
        raise ValueError("quantity allows at most 3 decimal places")
    return d.quantize(QTY_STEP)


def line_total(quantity: Decimal | int | str, unit_price_minor: int) -> int:
    """quantity × unit price, rounded half-up to whole minor units."""
    return round_half_up(normalise_quantity(quantity) * Decimal(unit_price_minor))


def line_tax(line_total_minor: int, tax_rate_bp: int) -> int:
    """Tax for one line: line total × rate (basis points, 1800 = 18%), rounded half-up per line."""
    return round_half_up(Decimal(line_total_minor) * Decimal(tax_rate_bp) / BP_DENOMINATOR)


@dataclass(frozen=True)
class Line:
    description: str
    quantity: Decimal
    unit_price_minor: int
    tax_rate_bp: int
    line_total_minor: int
    tax_minor: int


@dataclass(frozen=True)
class Totals:
    subtotal_minor: int
    tax_minor: int
    total_minor: int


def compute_lines(items: list[dict[str, Any]]) -> tuple[list[Line], Totals]:
    """Recompute every line and the invoice totals from raw items (never trust client-sent totals)."""
    lines: list[Line] = []
    for it in items:
        qty = normalise_quantity(it["quantity"])
        price = int(it["unit_price_minor"])
        bp = int(it.get("tax_rate_bp", 0))
        lt = line_total(qty, price)
        lines.append(Line(description=str(it["description"]), quantity=qty, unit_price_minor=price, tax_rate_bp=bp,
                          line_total_minor=lt, tax_minor=line_tax(lt, bp)))
    subtotal = sum(line.line_total_minor for line in lines)
    tax = sum(line.tax_minor for line in lines)
    return lines, Totals(subtotal_minor=subtotal, tax_minor=tax, total_minor=subtotal + tax)


MINOR_EXPONENT = {"JPY": 0, "KRW": 0, "BHD": 3, "KWD": 3, "OMR": 3}


def format_amount(amount_minor: int, currency: str) -> str:
    """Plain text amount for summaries, e.g. 'INR 1,234.50'. Exact: integer arithmetic only."""
    exp = MINOR_EXPONENT.get(currency, 2)
    sign = "-" if amount_minor < 0 else ""
    whole, frac = divmod(abs(amount_minor), 10**exp)
    return f"{currency} {sign}{whole:,}" + (f".{frac:0{exp}d}" if exp else "")


def format_number(year: int, seq: int) -> str:
    return f"INV-{year}-{seq:04d}"


def default_due_date(issue: date, payment_terms_days: int) -> date:
    return issue + timedelta(days=max(0, payment_terms_days))


def invoice_path(number: str) -> str:
    return f"invoices/{number}"


def event_payload(inv: dict[str, Any]) -> dict[str, Any]:
    """Common payload for invoice.created/sent/overdue/voided@1 (public contract)."""
    return {
        "invoice_id": str(inv["id"]), "number": inv["number"], "client_id": str(inv["client_id"]),
        "total_minor": int(inv["total_minor"]), "currency": str(inv["currency"]).strip(),
        "project_id": str(inv["project_id"]) if inv.get("project_id") else None, "path": invoice_path(inv["number"]),
    }


PAID_KEYS = ("invoice_id", "number", "client_id", "total_minor", "currency", "paid_on", "project_id")


def paid_payload(inv: dict[str, Any]) -> dict[str, Any]:
    """invoice.paid@1 — consumed by Money. Keys are exactly PAID_KEYS; do not add or rename."""
    base = event_payload(inv)
    paid_on = inv["paid_on"]
    return {k: (paid_on.isoformat() if isinstance(paid_on, date) else str(paid_on)) if k == "paid_on" else base[k]
            for k in PAID_KEYS}
