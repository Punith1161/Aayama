"""Pure money rules. No framework imports. Amounts are always integer minor units."""

from __future__ import annotations

import csv
import io
from collections.abc import Iterable, Mapping
from datetime import date
from typing import Any

# ISO 4217 codes in active use. Anything else is rejected at the API boundary.
_ISO_CODES = """
AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF
CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF
IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK
MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR
SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES
VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWL
"""
ISO_CURRENCIES = frozenset(_ISO_CODES.split())

MINOR_UNITS = {"JPY": 0, "KRW": 0, "VND": 0, "CLP": 0, "ISK": 0, "BHD": 3, "KWD": 3, "OMR": 3, "JOD": 3, "TND": 3}
SYMBOLS = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£", "JPY": "¥", "AUD": "A$", "CAD": "C$", "SGD": "S$"}

KINDS = ("income", "expense", "transfer")

DEFAULT_CATEGORIES: list[tuple[str, str, str]] = [
    ("Food", "expense", "#f97316"), ("Groceries", "expense", "#84cc16"), ("Transport", "expense", "#0ea5e9"),
    ("Rent", "expense", "#8b5cf6"), ("Utilities", "expense", "#14b8a6"), ("Shopping", "expense", "#ec4899"),
    ("Health", "expense", "#ef4444"), ("Entertainment", "expense", "#eab308"), ("Travel", "expense", "#06b6d4"),
    ("Education", "expense", "#6366f1"), ("Other", "expense", "#64748b"),
    ("Salary", "income", "#22c55e"), ("Freelance", "income", "#10b981"), ("Invoices", "income", "#059669"),
    ("Interest", "income", "#65a30d"), ("Other income", "income", "#4ade80"),
]

BUDGET_THRESHOLD_WARN = 80  # percent: UI shows a warning from here


def normalise_currency(value: str) -> str:
    code = value.strip().upper()
    if code not in ISO_CURRENCIES:
        raise ValueError("currency must be an ISO 4217 code such as INR or USD")
    return code


def exponent(currency: str) -> int:
    return MINOR_UNITS.get(currency, 2)


def format_minor(amount_minor: int, currency: str) -> str:
    """Display helper for summaries ('₹1,234.50'). Integer arithmetic only."""
    exp = exponent(currency)
    sign = "-" if amount_minor < 0 else ""
    whole, frac = divmod(abs(amount_minor), 10**exp) if exp else (abs(amount_minor), 0)
    body = f"{whole:,}" + (f".{frac:0{exp}d}" if exp else "")
    sym = SYMBOLS.get(currency)
    return f"{sign}{sym}{body}" if sym else f"{sign}{body} {currency}"


def month_start(d: date) -> date:
    return d.replace(day=1)


def parse_month(value: str | None, today: date) -> date:
    """'2026-11' or '2026-11-01' -> first of that month; None -> current month."""
    if not value:
        return month_start(today)
    parts = value.split("-")
    if len(parts) < 2:
        raise ValueError("month must look like YYYY-MM")
    y, m = int(parts[0]), int(parts[1])
    return date(y, m, 1)


def next_month(d: date) -> date:
    return date(d.year + (d.month // 12), d.month % 12 + 1, 1)


def months_back(d: date, n: int) -> date:
    """First of the month `n` months before `d`'s month."""
    idx = d.year * 12 + (d.month - 1) - n
    return date(idx // 12, idx % 12 + 1, 1)


def budget_percent(spent_minor: int, amount_minor: int) -> int:
    if amount_minor <= 0:
        return 0
    return (spent_minor * 100) // amount_minor


def crosses_budget(spent_before: int, spent_after: int, amount_minor: int) -> bool:
    """True when spending moves from within budget to over it."""
    return spent_before <= amount_minor < spent_after


def signed(kind: str, amount_minor: int) -> int:
    return amount_minor if kind == "income" else -amount_minor if kind == "expense" else 0


def describe(kind: str, category: str, note: str) -> str:
    return note or category or kind.title()


def to_csv(rows: Iterable[Mapping[str, Any]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["date", "kind", "category", "note", "amount", "currency", "amount_minor", "account", "id"])
    for r in rows:
        exp = exponent(r["currency"])
        amount = r["amount_minor"] if r["kind"] != "expense" else -r["amount_minor"]
        whole, frac = divmod(abs(amount), 10**exp) if exp else (abs(amount), 0)
        text = ("-" if amount < 0 else "") + str(whole) + (f".{frac:0{exp}d}" if exp else "")
        note = str(r.get("note") or "")
        if note[:1] in ("=", "+", "-", "@"):  # neutralise spreadsheet formula injection
            note = "'" + note
        w.writerow([r["occurred_on"].isoformat(), r["kind"], r["category"], note, text, r["currency"],
                    r["amount_minor"], r.get("account_name") or "", r["id"]])
    return buf.getvalue()
