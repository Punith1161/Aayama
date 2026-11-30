"""Invoices module — public index. Other code may import only from here (prefer `ctx.port("invoices")`)."""

from __future__ import annotations

from aayama_api.sdk import BackendModule, ScheduledJob

from .ports import InvoicesPort, InvoicesPortImpl
from .router import router
from .service import mark_overdue, on_purge, resolve_invoices, search_invoices

module = BackendModule(
    router=router,
    port=InvoicesPortImpl(),
    linkables={"invoice": resolve_invoices},
    search=search_invoices,
    on_purge=on_purge,
    jobs={"invoices.mark_overdue": ScheduledJob(handler=mark_overdue, every_minutes=60)},
)

__all__ = ["InvoicesPort", "module"]
