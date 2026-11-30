"""Whiteboards module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .router import router
from .service import on_purge, resolve_boards, search_boards

module = BackendModule(
    router=router,
    linkables={"whiteboard": resolve_boards},
    search=search_boards,
    on_purge=on_purge,
)

__all__ = ["module"]
