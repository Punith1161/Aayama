"""Generic links and cross-module search."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import fetch_all, get_conn
from aayama_api.core.errors import NotFound
from aayama_api.core.permissions.authorizer import Authorizer, Resource, get_authorizer, require
from aayama_api.core.registry import get_registry
from aayama_api.core.schemas import LinkCreate
from aayama_api.core.services import links as svc

router = APIRouter(prefix="/api/v1", tags=["links", "search"])


async def _ensure_can_see(conn: AsyncConnection, workspace_id: uuid.UUID, actor: Actor) -> None:
    ok = await fetch_all(
        conn,
        """select 1 where core.is_workspace_member(:w, :u) or exists (select 1 from core.projects p
           where p.workspace_id = :w and core.has_project_role(p.id, 'viewer', :u))""",
        w=workspace_id, u=actor.id,
    )
    if not ok:
        raise NotFound("Workspace not found")


@router.get("/workspaces/{workspace_id}/links")
async def list_links(workspace_id: uuid.UUID, entity_type: str, entity_id: uuid.UUID,
                     actor: Actor = Depends(current_actor),
                     conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    await _ensure_can_see(conn, workspace_id, actor)
    return await svc.list_links(conn, get_registry(), workspace_id, actor.id, entity_type, entity_id)


@router.post("/workspaces/{workspace_id}/links", status_code=201)
async def create_link(workspace_id: uuid.UUID, body: LinkCreate, actor: Actor = Depends(current_actor),
                      conn: AsyncConnection = Depends(get_conn),
                      authz: Authorizer = Depends(get_authorizer)) -> dict[str, Any]:
    # Guests (project-only access) may link entities inside their projects; members need link.create.
    rs = await authz.roles(actor.id, Resource(workspace_id=workspace_id))
    if rs.workspace_role is None:
        await _ensure_can_see(conn, workspace_id, actor)
    else:
        await authz.ensure(actor, "link.create", Resource(workspace_id=workspace_id))
    return await svc.create_link(conn, get_registry(), actor, workspace_id, (body.source_type, body.source_id),
                                 (body.target_type, body.target_id), body.relation)


@router.delete("/workspaces/{workspace_id}/links/{link_id}", status_code=204)
async def delete_link(workspace_id: uuid.UUID, link_id: uuid.UUID, actor: Actor = Depends(require("link.delete")),
                      conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.delete_link(conn, actor, workspace_id, link_id)
    return Response(status_code=204)


@router.get("/workspaces/{workspace_id}/linkable-types")
async def linkable_types(workspace_id: uuid.UUID, actor: Actor = Depends(current_actor),
                         conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, str]]:
    await _ensure_can_see(conn, workspace_id, actor)
    return await svc.linkable_types(conn, get_registry(), workspace_id)


@router.get("/search")
async def search(q: str = Query(min_length=1, max_length=200), workspace_id: uuid.UUID | None = None,
                 types: list[str] | None = Query(None), limit: int = Query(20, le=50),
                 actor: Actor = Depends(current_actor),
                 conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    rows = await fetch_all(
        conn,
        """select id from core.workspaces w where deleted_at is null and (cast(:w as uuid) is null or id = :w)
           and (core.is_workspace_member(w.id, :u) or exists (select 1 from core.projects p
                where p.workspace_id = w.id and core.has_project_role(p.id, 'viewer', :u)))""",
        w=workspace_id, u=actor.id,
    )
    return await svc.search(conn, get_registry(), actor.id, q, [r["id"] for r in rows], types, limit)
