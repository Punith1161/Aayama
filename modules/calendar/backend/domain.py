"""Pure calendar rules: time windows, event payloads, ICS rendering. No framework imports."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

DEFAULT_DURATION = timedelta(hours=1)
MAX_DURATION = timedelta(days=366)
MAX_RANGE = timedelta(days=400)


class TimeRangeError(ValueError):
    pass


def resolve_end(starts_at: datetime, ends_at: datetime | None, all_day: bool) -> datetime:
    """Default length is one hour (one day for all-day events); end may not precede start."""
    if ends_at is None:
        ends_at = starts_at + (timedelta(days=1) if all_day else DEFAULT_DURATION)
    if ends_at < starts_at:
        raise TimeRangeError("ends_at must be on or after starts_at")
    if ends_at - starts_at > MAX_DURATION:
        raise TimeRangeError("an event may last at most one year")
    return ends_at


def check_range(start: datetime, end: datetime) -> None:
    if end <= start:
        raise TimeRangeError("end must be after start")
    if end - start > MAX_RANGE:
        raise TimeRangeError("range may span at most 400 days")


def event_path(event_id: uuid.UUID) -> str:
    return f"calendar?event={event_id}"


def event_payload(row: dict[str, Any]) -> dict[str, Any]:
    """Public payload for event.* events (consumers: timeline, automations)."""
    return {
        "event_id": str(row["id"]),
        "title": row["title"],
        "kind": row["kind"],
        "starts_at": _iso(row["starts_at"]),
        "ends_at": _iso(row["ends_at"]),
        "all_day": row["all_day"],
        "project_id": str(row["project_id"]) if row.get("project_id") else None,
        "path": event_path(row["id"]),
    }


def action_item_payload(item: dict[str, Any], event: dict[str, Any]) -> dict[str, Any]:
    """meeting.action_item_created@1 — the contract the Tasks module consumes."""
    due = item.get("due_date")
    return {
        "item_id": str(item["id"]),
        "meeting_id": str(event["id"]),
        "title": item["title"],
        "assignee_id": str(item["assignee_id"]) if item.get("assignee_id") else None,
        "due_date": due.isoformat() if isinstance(due, date) else due,
        "project_id": str(event["project_id"]) if event.get("project_id") else None,
        "path": event_path(event["id"]),
    }


def _iso(v: Any) -> Any:
    return v.isoformat() if isinstance(v, datetime) else v


# ------------------------------------------------------------------ ICS (RFC 5545)
def _ics_escape(text: str) -> str:
    return (text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
            .replace("\r\n", "\\n").replace("\n", "\\n").replace("\r", "\\n"))


def _fold(line: str) -> str:
    """Fold lines longer than 75 octets (RFC 5545 §3.1)."""
    out, cur = [], ""
    for ch in line:
        if len((cur + ch).encode()) > 75:
            out.append(cur)
            cur = " " + ch
        else:
            cur += ch
    out.append(cur)
    return "\r\n".join(out)


def _utc(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")


def render_ics(event: dict[str, Any], attendees: list[dict[str, Any]], *, host: str = "aayama.app") -> str:
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Aayama//Calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        f"UID:{event['id']}@{host}",
        f"DTSTAMP:{_utc(event['updated_at'])}",
    ]
    if event["all_day"]:
        start: date = event["starts_at"].astimezone(UTC).date()
        end: date = max(event["ends_at"].astimezone(UTC).date(), start + timedelta(days=1))
        lines += [f"DTSTART;VALUE=DATE:{start:%Y%m%d}", f"DTEND;VALUE=DATE:{end:%Y%m%d}"]
    else:
        lines += [f"DTSTART:{_utc(event['starts_at'])}", f"DTEND:{_utc(event['ends_at'])}"]
    lines.append(f"SUMMARY:{_ics_escape(event['title'])}")
    desc = event.get("description") or ""
    if event.get("agenda"):
        desc = (desc + "\n\nAgenda:\n" if desc else "Agenda:\n") + event["agenda"]
    if desc:
        lines.append(f"DESCRIPTION:{_ics_escape(desc)}")
    if event.get("location"):
        lines.append(f"LOCATION:{_ics_escape(event['location'])}")
    partstat = {"pending": "NEEDS-ACTION", "accepted": "ACCEPTED", "declined": "DECLINED", "tentative": "TENTATIVE"}
    for a in attendees:
        email = a.get("email") or a.get("user_email")
        if not email:
            continue
        cn = a.get("display_name")
        params = f";CN={_ics_escape(cn)}" if cn else ""
        lines.append(f"ATTENDEE{params};PARTSTAT={partstat.get(a['response'], 'NEEDS-ACTION')}:mailto:{email}")
    lines += ["END:VEVENT", "END:VCALENDAR"]
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"
