from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel


class Entry(BaseModel):
    id: uuid.UUID
    event_type: str
    entity_type: str | None
    entity_id: uuid.UUID | None
    project_id: uuid.UUID | None
    summary: str
    icon: str
    path: str | None
    occurred_at: datetime
    actor_id: uuid.UUID | None
    actor_name: str | None
    actor_avatar: str | None


class EntryPage(BaseModel):
    items: list[Entry]
    next_cursor: str | None = None
