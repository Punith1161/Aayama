"""Authorizer: loads an actor's roles for a resource and applies the policy table."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import fetch_one, get_conn
from aayama_api.core.errors import Forbidden, NotFound
from aayama_api.core.permissions.policies import POLICIES, RoleSet, decide


@dataclass(frozen=True)
class Resource:
    org_id: uuid.UUID | None = None
    workspace_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None


class Authorizer:
    def __init__(self, conn: AsyncConnection) -> None:
        self.conn = conn
        self._cache: dict[tuple[uuid.UUID, Resource], RoleSet] = {}

    async def roles(self, actor_id: uuid.UUID, res: Resource) -> RoleSet:
        key = (actor_id, res)
        if key in self._cache:
            return self._cache[key]
        ws_id, org_id = res.workspace_id, res.org_id
        if res.project_id is not None and ws_id is None:
            row = await fetch_one(self.conn, "select workspace_id from core.projects where id = :p", p=res.project_id)
            if row is None:
                raise NotFound("Project not found")
            ws_id = row["workspace_id"]
        archived = False
        if ws_id is not None:
            ws = await fetch_one(
                self.conn,
                "select org_id, archived_at from core.workspaces where id = :w and deleted_at is null", w=ws_id,
            )
            if ws is None:
                raise NotFound("Workspace not found")
            org_id = org_id or ws["org_id"]
            archived = ws["archived_at"] is not None
        row = await fetch_one(
            self.conn,
            """select
                 case when cast(:o as uuid) is null then null else core.org_role(cast(:o as uuid), :u) end as org_role,
                 case when cast(:w as uuid) is null then null else core.workspace_role(cast(:w as uuid), :u) end as ws_role,
                 case when cast(:p as uuid) is null then null else core.project_role(cast(:p as uuid), :u) end as proj_role""",
            o=org_id, w=ws_id, p=res.project_id, u=actor_id,
        )
        assert row is not None
        rs = RoleSet(
            org_role=row["org_role"], workspace_role=row["ws_role"], project_role=row["proj_role"],
            in_project=res.project_id is not None, workspace_archived=archived,
        )
        self._cache[key] = rs
        return rs

    async def can(self, actor: Actor, capability: str, res: Resource) -> bool:
        cap = POLICIES.get(capability)
        return decide(cap, await self.roles(actor.id, res))

    async def ensure(self, actor: Actor, capability: str, res: Resource) -> None:
        cap = POLICIES.get(capability)
        rs = await self.roles(actor.id, res)
        if decide(cap, rs):
            return
        # Hide existence of things the actor cannot see at all.
        if res.project_id is not None and rs.project_role is None and rs.workspace_role != "manager":
            raise NotFound("Project not found")
        if res.workspace_id is not None and rs.workspace_role is None and not rs.in_project:
            raise NotFound("Workspace not found")
        if res.org_id is not None and cap.scope == "org" and rs.org_role is None:
            raise NotFound("Organisation not found")
        raise Forbidden(f"Missing capability {capability}")


async def get_authorizer(conn: AsyncConnection = Depends(get_conn)) -> Authorizer:
    return Authorizer(conn)


def _uuid_param(request: Request, name: str) -> uuid.UUID | None:
    raw = request.path_params.get(name)
    if raw is None:
        return None
    try:
        return uuid.UUID(str(raw))
    except ValueError as exc:
        raise NotFound() from exc


def require(capability: str) -> Callable[..., Awaitable[Actor]]:
    """Route dependency: `Depends(require("task.create"))`.

    Resolves the resource from path params `org_id`, `workspace_id`, `project_id`.
    Returns the actor so routes can use it directly.
    """

    async def _dep(
        request: Request,
        actor: Actor = Depends(current_actor),
        authz: Authorizer = Depends(get_authorizer),
    ) -> Actor:
        res = Resource(
            org_id=_uuid_param(request, "org_id"),
            workspace_id=_uuid_param(request, "workspace_id"),
            project_id=_uuid_param(request, "project_id"),
        )
        await authz.ensure(actor, capability, res)
        return actor

    _dep.__name__ = f"require_{capability.replace('.', '_')}"
    return _dep
