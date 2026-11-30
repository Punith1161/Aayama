"""Types a module's backend exports, and the per-request ModuleContext it receives."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.audit import audit
from aayama_api.core.auth import Actor
from aayama_api.core.events import Event, publish
from aayama_api.core.permissions.authorizer import Authorizer, Resource

if TYPE_CHECKING:
    from aayama_api.core.registry import ModuleRegistry


class EntitySummary(BaseModel):
    """How any module's entity appears in link pickers, search results and linked-item panels."""

    type: str                       # e.g. "task"
    id: uuid.UUID
    workspace_id: uuid.UUID
    project_id: uuid.UUID | None = None
    title: str
    subtitle: str = ""
    path: str                       # relative to /w/{wsSlug}/, e.g. "tasks?task=<id>"
    icon: str = "circle"
    status: str | None = None


# (conn, workspace_id, ids, viewer_id) -> summaries the viewer is allowed to see
LinkableResolver = Callable[[AsyncConnection, uuid.UUID, list[uuid.UUID], uuid.UUID], Awaitable[list[EntitySummary]]]
# (conn, workspace_ids, query, viewer_id, limit) -> summaries the viewer is allowed to see
SearchProvider = Callable[[AsyncConnection, list[uuid.UUID], str, uuid.UUID, int], Awaitable[list[EntitySummary]]]
EventHandler = Callable[[AsyncConnection, Event], Awaitable[None]]
# (conn, workspace_id, params, triggering_event) -> result dict for the run log
ActionHandler = Callable[[AsyncConnection, uuid.UUID, dict[str, Any], Event], Awaitable[dict[str, Any]]]
# (conn, project_ids) -> {project_id: {"total": n, "done": n, "overdue": n}}
ProjectStatsProvider = Callable[[AsyncConnection, list[uuid.UUID]], Awaitable[dict[uuid.UUID, dict[str, int]]]]
# Scheduled job: (conn) -> number of rows affected. Runs every `every_minutes` in the worker loop.
JobHandler = Callable[[AsyncConnection], Awaitable[int]]


@dataclass(frozen=True)
class ScheduledJob:
    handler: JobHandler
    every_minutes: int = 60


LifecycleHook = Callable[[AsyncConnection, uuid.UUID, uuid.UUID | None], Awaitable[None]]


@dataclass
class BackendModule:
    """Exported as `module` from modules/<key>/backend/__init__.py."""

    router: APIRouter | None = None            # mounted at /api/v1/workspaces/{workspace_id}
    port: object | None = None                 # public service interface, fetched via registry.get_port(key)
    event_handlers: dict[str, EventHandler] = field(default_factory=dict)   # "task.completed@1" -> handler
    linkables: dict[str, LinkableResolver] = field(default_factory=dict)    # entity type -> resolver
    search: SearchProvider | None = None
    actions: dict[str, ActionHandler] = field(default_factory=dict)          # automation actions
    on_install: LifecycleHook | None = None    # (conn, workspace_id, actor_id) seed defaults
    on_purge: LifecycleHook | None = None      # (conn, workspace_id, actor_id) delete module data
    project_stats: ProjectStatsProvider | None = None   # progress shown on the project list
    jobs: dict[str, ScheduledJob] = field(default_factory=dict)   # "invoices.mark_overdue" -> job


@dataclass
class Workspace:
    id: uuid.UUID
    slug: str
    name: str
    type: str
    org_id: uuid.UUID | None
    owner_id: uuid.UUID
    currency: str
    timezone: str
    archived: bool


@dataclass
class ModuleContext:
    """Everything a module route needs. Obtain with `Depends(module_context("tasks"))`."""

    module_key: str
    conn: AsyncConnection
    actor: Actor
    workspace: Workspace
    authz: Authorizer
    registry: ModuleRegistry
    trace_id: str | None = None

    async def can(self, capability: str, project_id: uuid.UUID | None = None) -> bool:
        return await self.authz.can(self.actor, capability, Resource(workspace_id=self.workspace.id,
                                                                         project_id=project_id))

    async def ensure(self, capability: str, project_id: uuid.UUID | None = None) -> None:
        await self.authz.ensure(self.actor, capability, Resource(workspace_id=self.workspace.id,
                                                                    project_id=project_id))

    async def publish(self, event_type: str, payload: dict[str, Any], version: int = 1) -> uuid.UUID:
        return await publish(self.conn, event_type, payload, workspace_id=self.workspace.id,
                             actor_id=self.actor.id, version=version, trace_id=self.trace_id)

    async def audit(self, action: str, entity_type: str, entity_id: uuid.UUID | None,
                    data: dict[str, Any] | None = None) -> None:
        await audit(self.conn, action=action, entity_type=entity_type, entity_id=entity_id,
                    actor_id=self.actor.id, workspace_id=self.workspace.id, org_id=self.workspace.org_id,
                    data=data, ip=self.actor.ip)

    async def module_enabled(self, key: str) -> bool:
        return await self.registry.is_enabled(self.conn, self.workspace.id, key)

    def port(self, key: str) -> Any:
        """Another module's published port (or None if that module is not installed)."""
        return self.registry.get_port(key)

    def visible_sql(self, ws_col: str = "workspace_id", project_col: str = "project_id") -> str:
        """SQL predicate restricting rows to what the actor may read. Bind `:viewer_id`."""
        return f"core.can_read_entity({ws_col}, {project_col}, :viewer_id)"
