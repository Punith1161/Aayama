"""Notes module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .ports import NotesPort, NotesPortImpl
from .router import router
from .service import on_purge, resolve_notes, search_notes

module = BackendModule(
    router=router,
    port=NotesPortImpl(),
    linkables={"note": resolve_notes},
    search=search_notes,
    on_purge=on_purge,
)

__all__ = ["NotesPort", "module"]
