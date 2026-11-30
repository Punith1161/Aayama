"""Pure money rules. No framework imports. Amounts are always integer minor units."""

from __future__ import annotations

import csv
import io
from collections.abc import Iterable, Mapping
from datetime import date, timedelta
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

# How an expense was paid. Mirrors the check constraint in 20261216000200_money_payment_method.sql.
PAYMENT_METHODS = ("cash", "upi", "debit_card", "credit_card", "net_banking", "wallet", "other")
STATS_MAX_DAYS = 366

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


def week_start(d: date) -> date:
    """Monday of `d`'s ISO week."""
    return d - timedelta(days=d.weekday())


def days_between(start: date, end_inclusive: date) -> int:
    return (end_inclusive - start).days + 1


def share_percent(part: int, whole: int) -> float:
    """Share of a total as a percentage with one decimal (display value; amounts stay integers)."""
    if whole <= 0:
        return 0.0
    return round(part * 1000 / whole) / 10


def change_percent(current: int, previous: int) -> float | None:
    """Period-over-period change with one decimal; None when there is nothing to compare against."""
    if previous <= 0:
        return None
    return round((current - previous) * 1000 / previous) / 10


def _bump(bucket: dict[Any, list[int]], key: Any, amount: int, n: int) -> None:
    slot = bucket.setdefault(key, [0, 0])
    slot[0] += amount
    slot[1] += n


def aggregate_expenses(rows: Iterable[Mapping[str, Any]], start: date, end_inclusive: date) -> dict[str, Any]:
    """Pure roll-up of expense rows grouped by (occurred_on, category, payment_method) with
    `amount_minor` and `count`. Returns totals plus zero-filled by_day / by_week series and
    by_category / by_payment_method breakdowns, largest first. Integer minor units throughout."""
    days = days_between(start, end_inclusive)
    by_day: dict[date, list[int]] = {start + timedelta(days=i): [0, 0] for i in range(days)}
    by_week: dict[date, list[int]] = {}
    w = week_start(start)
    while w <= end_inclusive:
        by_week[w] = [0, 0]
        w += timedelta(days=7)
    by_cat: dict[str, list[int]] = {}
    by_pm: dict[str, list[int]] = {}
    total = count = 0
    for r in rows:
        d: date = r["occurred_on"]
        if d < start or d > end_inclusive:
            continue
        amt, n = int(r["amount_minor"]), int(r["count"])
        total += amt
        count += n
        _bump(by_day, d, amt, n)
        _bump(by_week, week_start(d), amt, n)
        _bump(by_cat, r["category"] or "Uncategorised", amt, n)
        _bump(by_pm, r["payment_method"] or "other", amt, n)

    def ranked(src: dict[str, list[int]], label: str) -> list[dict[str, Any]]:
        out = [{label: k, "amount_minor": v[0], "count": v[1], "percent": share_percent(v[0], total)}
               for k, v in src.items()]
        return sorted(out, key=lambda x: (-x["amount_minor"], str(x[label])))

    return {
        "totals": {"total_minor": total, "count": count, "days": days, "avg_per_day_minor": total // days,
                   "avg_per_expense_minor": total // count if count else 0},
        "by_day": [{"date": k, "amount_minor": v[0], "count": v[1]} for k, v in sorted(by_day.items())],
        "by_week": [{"week_start": k, "amount_minor": v[0], "count": v[1]} for k, v in sorted(by_week.items())],
        "by_category": ranked(by_cat, "category"),
        "by_payment_method": ranked(by_pm, "payment_method"),
    }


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
    w.writerow(["date", "kind", "category", "note", "amount", "currency", "amount_minor", "account", "id",
                "payment_method"])
    for r in rows:
        exp = exponent(r["currency"])
        amount = r["amount_minor"] if r["kind"] != "expense" else -r["amount_minor"]
        whole, frac = divmod(abs(amount), 10**exp) if exp else (abs(amount), 0)
        text = ("-" if amount < 0 else "") + str(whole) + (f".{frac:0{exp}d}" if exp else "")
        note = str(r.get("note") or "")
        if note[:1] in ("=", "+", "-", "@"):  # neutralise spreadsheet formula injection
            note = "'" + note
        w.writerow([r["occurred_on"].isoformat(), r["kind"], r["category"], note, text, r["currency"],
                    r["amount_minor"], r.get("account_name") or "", r["id"], r.get("payment_method") or "other"])
    return buf.getvalue()
