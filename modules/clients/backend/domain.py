"""Pure rules for clients. No framework imports."""

from __future__ import annotations

from typing import Any

PORT_FIELDS = ("id", "name", "email", "currency", "payment_terms_days", "billing_address")


def escape_like(q: str) -> str:
    """Escape LIKE wildcards so user input matches literally (Postgres default escape is backslash)."""
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def contains_pattern(q: str | None) -> str | None:
    q = (q or "").strip()
    return f"%{escape_like(q)}%" if q else None


def port_view(row: dict[str, Any]) -> dict[str, Any]:
    """The stable shape other modules receive from ClientsPort (a public contract)."""
    out = {k: row[k] for k in PORT_FIELDS}
    out["currency"] = str(out["currency"]).strip()
    return out


def client_path(client_id: object) -> str:
    return f"clients?client={client_id}"


def subtitle(company: str, email: str) -> str:
    return " · ".join(p for p in (company, email) if p)
