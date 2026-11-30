"""Connectivity module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .ports import ConnectivityPort, ConnectivityPortImpl
from .providers import GMAIL, HOSTINGER, ONEDRIVE, PROVIDERS, ProviderSpec
from .router import router
from .service import ConnectionInfo, ConnectionUnavailable, MailAccess, on_purge

module = BackendModule(router=router, port=ConnectivityPortImpl(), on_purge=on_purge)

__all__ = ["GMAIL", "HOSTINGER", "ONEDRIVE", "PROVIDERS", "ConnectionInfo", "ConnectionUnavailable",
           "ConnectivityPort", "MailAccess", "ProviderSpec", "module"]
