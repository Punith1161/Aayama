"""People module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .ports import PeoplePort, PeoplePortImpl
from .router import router
from .service import on_purge, resolve_people, search_people

module = BackendModule(
    router=router,
    port=PeoplePortImpl(),
    linkables={"person": resolve_people},
    search=search_people,
    on_purge=on_purge,
)

__all__ = ["PeoplePort", "module"]
