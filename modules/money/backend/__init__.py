"""Money module — public index. Other code may import only from here (prefer ctx.port("money"))."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .events import on_invoice_paid
from .ports import MoneyPort, MoneyPortImpl
from .router import router
from .service import on_install, on_purge, resolve_transactions, search_transactions

module = BackendModule(
    router=router,
    port=MoneyPortImpl(),
    event_handlers={"invoice.paid@1": on_invoice_paid},
    linkables={"transaction": resolve_transactions},
    search=search_transactions,
    on_install=on_install,
    on_purge=on_purge,
)

__all__ = ["MoneyPort", "module"]
