"""Clients module — public index. Other code may import only from here (prefer `ctx.port("clients")`)."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .ports import ClientsPort, ClientsPortImpl
from .router import router
from .service import on_purge, resolve_clients, search_clients

module = BackendModule(
    router=router,
    port=ClientsPortImpl(),
    linkables={"client": resolve_clients},
    search=search_clients,
    on_purge=on_purge,
)

__all__ = ["ClientsPort", "module"]
