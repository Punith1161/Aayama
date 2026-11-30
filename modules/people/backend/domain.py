"""Pure contact rules. No framework imports."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

EMAIL_RE = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
                      r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$")
TAG_RE = re.compile(r"[^a-z0-9 _-]")
MAX_TAGS = 20
MAX_IMPORT_ROWS = 1000
TEXT_LIMITS = {"full_name": 200, "phone": 50, "company": 200, "title": 200, "notes": 5000}


def valid_email(email: str) -> bool:
    return len(email) <= 320 and bool(EMAIL_RE.match(email))


def normalise_email(email: str | None) -> str | None:
    e = (email or "").strip()
    return e.lower() if e else None


def normalise_tags(tags: Any) -> list[str]:
    """Lower-case, trimmed, de-duplicated tags. Accepts a list or a comma/semicolon separated string."""
    raw = re.split(r"[;,]", tags) if isinstance(tags, str) else list(tags or [])
    out: list[str] = []
    for t in raw:
        tag = TAG_RE.sub("", str(t).strip().lower())[:40].strip()
        if tag and tag not in out:
            out.append(tag)
    return out[:MAX_TAGS]


def valid_url(url: str) -> bool:
    return url.startswith(("https://", "http://")) and len(url) <= 2000 and " " not in url


@dataclass
class RowResult:
    values: dict[str, Any] = field(default_factory=dict)
    errors: list[tuple[str, str]] = field(default_factory=list)   # (field, message)


def validate_row(row: dict[str, Any]) -> RowResult:
    """Validate one contact (from the form or a CSV row). Unknown keys are ignored."""
    res = RowResult()
    name = str(row.get("full_name") or "").strip()
    if not name:
        res.errors.append(("full_name", "Name is required"))
    res.values["full_name"] = name
    email = normalise_email(row.get("email"))
    if email is not None and not valid_email(email):
        res.errors.append(("email", f"“{email}” is not a valid email address"))
    res.values["email"] = email
    for key in ("phone", "company", "title", "notes"):
        val = str(row.get(key) or "").strip()
        if len(val) > TEXT_LIMITS[key]:
            res.errors.append((key, f"Must be at most {TEXT_LIMITS[key]} characters"))
        res.values[key] = val
    if len(name) > TEXT_LIMITS["full_name"]:
        res.errors.append(("full_name", f"Must be at most {TEXT_LIMITS['full_name']} characters"))
    res.values["tags"] = normalise_tags(row.get("tags"))
    avatar = str(row.get("avatar_url") or "").strip() or None
    if avatar is not None and not valid_url(avatar):
        res.errors.append(("avatar_url", "Avatar must be an http(s) URL"))
    res.values["avatar_url"] = avatar
    return res


def person_path(person_id: Any) -> str:
    return f"people?person={person_id}"
