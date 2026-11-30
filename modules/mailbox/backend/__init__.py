"""Mailbox module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .ports import MailboxPort, MailboxPortImpl
from .router import router
from .service import on_purge, resolve_mail, search_mail

module = BackendModule(
    router=router,
    port=MailboxPortImpl(),
    linkables={"mail": resolve_mail},
    search=search_mail,
    on_purge=on_purge,
)

__all__ = ["MailboxPort", "module"]
