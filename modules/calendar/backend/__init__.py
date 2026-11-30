"""Calendar module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .ports import CalendarPort, CalendarPortImpl
from .router import router
from .service import on_purge, resolve_events, search_events

module = BackendModule(
    router=router,
    port=CalendarPortImpl(),
    linkables={"event": resolve_events},
    search=search_events,
    on_purge=on_purge,
)

__all__ = ["CalendarPort", "module"]
