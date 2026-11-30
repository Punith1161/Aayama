"""Pure whiteboard rules. No framework imports."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Any

MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024
MAX_THUMBNAIL_BYTES = 512 * 1024
UPDATED_EVENT_EVERY = timedelta(minutes=10)


def snapshot_size(snapshot: Any) -> int:
    return len(json.dumps(snapshot, separators=(",", ":"), default=str).encode())


def revision_etag(revision: int) -> str:
    return f'"{revision}"'


def should_emit_update(last_event_at: datetime | None, now: datetime) -> bool:
    """whiteboard.updated@1 is throttled to once per 10 minutes per board."""
    return last_event_at is None or now - last_event_at >= UPDATED_EVENT_EVERY


def thumbnail_ok(svg: str) -> bool:
    s = svg.lstrip()
    return s.startswith("<svg") or s.startswith("<?xml")
