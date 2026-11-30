"""Public shared kernel for modules. Modules may import ONLY from `aayama_api.sdk`
(enforced by import-linter). Keep this surface small and stable."""

from aayama_api.core.audit import notify
from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import as_json, execute, fetch_all, fetch_one, fetch_val, get_conn
from aayama_api.core.errors import (
    Conflict,
    DomainError,
    Forbidden,
    NotFound,
    PreconditionFailed,
    ValidationFailed,
)
from aayama_api.core.events import Event, publish
from aayama_api.core.http import (
    Page,
    check_if_match,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
    idempotent,
    set_etag,
)
from aayama_api.core.module_api import (
    ActionHandler,
    BackendModule,
    EntitySummary,
    EventHandler,
    LinkableResolver,
    ModuleContext,
    ProjectStatsProvider,
    SearchProvider,
    Workspace,
)
from aayama_api.core.money import Money
from aayama_api.core.registry import module_context
from aayama_api.core.slugs import slugify, unique_child_slug

__all__ = [
    "ActionHandler", "Actor", "ProjectStatsProvider", "notify", "BackendModule", "Conflict", "DomainError", "EntitySummary", "Event",
    "EventHandler", "Forbidden", "LinkableResolver", "ModuleContext", "Money", "NotFound", "Page",
    "PreconditionFailed", "SearchProvider", "ValidationFailed", "Workspace", "as_json", "check_if_match",
    "clamp_limit", "current_actor", "decode_cursor", "encode_cursor", "etag_of", "execute", "fetch_all",
    "fetch_one", "fetch_val", "get_conn", "idempotent", "module_context", "publish", "set_etag", "slugify",
    "unique_child_slug",
]
