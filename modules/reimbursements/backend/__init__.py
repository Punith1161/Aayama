"""Reimbursements module — public index. Pays claims through ctx.port("money")."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .router import router
from .service import on_purge

module = BackendModule(router=router, on_purge=on_purge)

__all__ = ["module"]
