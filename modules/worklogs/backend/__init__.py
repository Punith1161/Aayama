"""Worklogs module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .ports import WorklogsPort, WorklogsPortImpl
from .router import router
from .service import on_purge

module = BackendModule(router=router, port=WorklogsPortImpl(), on_purge=on_purge)

__all__ = ["WorklogsPort", "module"]
