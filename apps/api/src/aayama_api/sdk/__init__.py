"""Public shared kernel for modules. Modules may import ONLY from `aayama_api.sdk`
(enforced by import-linter). Keep this surface small and stable."""

import uuid

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.audit import notify
from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import as_json, execute, fetch_all, fetch_one, fetch_val, get_conn
from aayama_api.core.errors import (
    Conflict,
    DomainError,
    Forbidden,
    NotFound,
    PayloadTooLarge,
    PreconditionFailed,
    PreconditionRequired,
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
from aayama_api.core.manifest import ActionSpec, ModuleManifest
from aayama_api.core.module_api import (
    ActionHandler,
    BackendModule,
    EntitySummary,
    EventHandler,
    LinkableResolver,
    ModuleContext,
    ProjectStatsProvider,
    ScheduledJob,
    SearchProvider,
    Workspace,
)
from aayama_api.core.money import Money
from aayama_api.core.registry import get_registry, module_context
from aayama_api.core.slugs import record_redirect, resolve_redirect, slugify, unique_child_slug
from aayama_api.core.storage import (
    SignedUpload,
    StorageBackend,
    StorageError,
    check_upload,
    get_storage,
    object_path,
)
from aayama_api.settings import Settings, get_settings


def registered_actions() -> dict[str, tuple[str, ActionSpec, ActionHandler]]:
    """Every automation action any module registered: key -> (module_key, spec, handler)."""
    return get_registry().actions()


def module_manifests() -> list[ModuleManifest]:
    """All installed module manifests (e.g. the event catalogue for the automation builder)."""
    return get_registry().manifests()


async def module_enabled(conn: AsyncConnection, workspace_id: uuid.UUID | None, key: str) -> bool:
    """For event handlers / jobs that have no ModuleContext."""
    return await get_registry().is_enabled(conn, workspace_id, key)

__all__ = [
    "ActionHandler", "Actor", "ProjectStatsProvider", "notify", "BackendModule", "Conflict", "DomainError", "EntitySummary", "Event",
    "EventHandler", "Forbidden", "LinkableResolver", "ModuleContext", "Money", "NotFound", "Page",
    "PreconditionFailed", "SearchProvider", "ValidationFailed", "Workspace", "as_json", "check_if_match",
    "clamp_limit", "current_actor", "decode_cursor", "encode_cursor", "etag_of", "execute", "fetch_all",
    "fetch_one", "fetch_val", "get_conn", "idempotent", "module_context", "publish", "set_etag", "slugify",
    "unique_child_slug", "ActionSpec", "ScheduledJob", "SignedUpload", "StorageBackend", "StorageError",
    "check_upload", "get_storage", "object_path", "registered_actions", "module_enabled",
    "ModuleManifest", "module_manifests", "record_redirect", "resolve_redirect",
    "get_registry", "PayloadTooLarge", "PreconditionRequired", "Settings", "get_settings",
]
