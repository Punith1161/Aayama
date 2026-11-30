"""Documents module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule, ScheduledJob

from .ports import DocumentsPort, DocumentsPortImpl
from .router import router
from .scanning import VirusScanner, set_scanner
from .service import on_purge, purge_expired, resolve_documents, search_documents

module = BackendModule(
    router=router,
    port=DocumentsPortImpl(),
    linkables={"document": resolve_documents},
    search=search_documents,
    on_purge=on_purge,
    jobs={"documents.purge_expired": ScheduledJob(handler=purge_expired, every_minutes=60)},
)

__all__ = ["DocumentsPort", "VirusScanner", "module", "set_scanner"]
