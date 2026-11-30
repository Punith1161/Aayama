"""Mailbox module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule, ScheduledJob

from .ports import MailboxPort, MailboxPortImpl
from .router import router
from .service import on_purge, resolve_mail, search_mail
from .sync import JOB_EVERY_MINUTES, sync_job

module = BackendModule(
    router=router,
    port=MailboxPortImpl(),
    linkables={"mail": resolve_mail},
    search=search_mail,
    on_purge=on_purge,
    jobs={"mailbox.sync_accounts": ScheduledJob(handler=sync_job, every_minutes=JOB_EVERY_MINUTES)},
)

__all__ = ["MailboxPort", "module"]
