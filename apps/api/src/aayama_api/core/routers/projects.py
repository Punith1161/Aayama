"""Project routes (owners, members, transfer)."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import get_conn
from aayama_api.core.errors import NotFound
from aayama_api.core.http import check_if_match, etag_of, idempotent, set_etag
from aayama_api.core.permissions.authorizer import Authorizer, Resource, get_authorizer, require
from aayama_api.core.registry import get_registry
from aayama_api.core.schemas import OwnerBody, ProjectCreate, ProjectMemberBody, ProjectPatch
from aayama_api.core.services import projects as svc


async def _guard(workspace_id: uuid.UUID, actor: Actor = Depends(current_actor),
                 conn: AsyncConnection = Depends(get_conn)) -> None:
    """Every project route: caller must see the workspace and the Projects module must be enabled."""
    from aayama_api.core.db import fetch_val
    visible = await fetch_val(
        conn,
        """select core.is_workspace_member(:w, :u) or exists (select 1 from core.projects p
           where p.workspace_id = :w and core.has_project_role(p.id, 'viewer', :u))""",
        w=workspace_id, u=actor.id,
    )
    if not visible:
        raise NotFound("Workspace not found")
    await _ensure_projects_enabled(conn, workspace_id)


router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/projects", tags=["projects"], dependencies=[Depends(_guard)])


async def _ensure_projects_enabled(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    if not await get_registry().is_enabled(conn, workspace_id, "projects"):
        from aayama_api.core.errors import ModuleDisabled
        raise ModuleDisabled("The Projects module is not enabled in this workspace")


@router.get("")
async def list_projects(workspace_id: uuid.UUID, status: str | None = None, actor: Actor = Depends(current_actor),
                        conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    await _ensure_projects_enabled(conn, workspace_id)
    return await svc.list_projects(conn, get_registry(), workspace_id, actor.id, status)


@router.post("", status_code=201)
async def create_project(workspace_id: uuid.UUID, body: ProjectCreate, request: Request,
                         actor: Actor = Depends(require("project.create")),
                         conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    await _ensure_projects_enabled(conn, workspace_id)

    async def produce() -> dict[str, Any]:
        pid = await svc.create_project(conn, actor, workspace_id, body.model_dump(exclude_unset=True))
        return await svc.get_project(conn, workspace_id, pid, actor.id)

    result: dict[str, Any] = await idempotent(conn, request, actor.id, body, produce)
    return result


@router.get("/by-slug/{slug}")
async def by_slug(workspace_id: uuid.UUID, slug: str, response: Response, actor: Actor = Depends(current_actor),
                  conn: AsyncConnection = Depends(get_conn),
                  authz: Authorizer = Depends(get_authorizer)) -> dict[str, Any]:
    pid, redirected = await svc.resolve_slug(conn, workspace_id, slug)
    if pid is None:
        raise NotFound("Project not found")
    await authz.ensure(actor, "project.read", Resource(workspace_id=workspace_id, project_id=pid))
    p = await svc.get_project(conn, workspace_id, pid, actor.id)
    set_etag(response, etag_of(p["id"], p["updated_at"]))
    return {**p, "redirected": redirected}


@router.get("/{project_id}")
async def get_project(workspace_id: uuid.UUID, project_id: uuid.UUID, response: Response,
                      actor: Actor = Depends(require("project.read")),
                      conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    p = await svc.get_project(conn, workspace_id, project_id, actor.id)
    set_etag(response, etag_of(p["id"], p["updated_at"]))
    return p


@router.patch("/{project_id}")
async def patch_project(workspace_id: uuid.UUID, project_id: uuid.UUID, body: ProjectPatch, request: Request,
                        response: Response, actor: Actor = Depends(require("project.update")),
                        conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    current = await svc.get_project(conn, workspace_id, project_id, actor.id)
    check_if_match(request, etag_of(current["id"], current["updated_at"]))
    await svc.update_project(conn, actor, workspace_id, project_id, body.model_dump(exclude_unset=True))
    p = await svc.get_project(conn, workspace_id, project_id, actor.id)
    set_etag(response, etag_of(p["id"], p["updated_at"]))
    return p


@router.delete("/{project_id}", status_code=204)
async def delete_project(workspace_id: uuid.UUID, project_id: uuid.UUID,
                         actor: Actor = Depends(require("project.delete")),
                         conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.delete_project(conn, actor, workspace_id, project_id)
    return Response(status_code=204)


@router.put("/{project_id}/owner")
async def transfer_owner(workspace_id: uuid.UUID, project_id: uuid.UUID, body: OwnerBody,
                         actor: Actor = Depends(require("project.transfer")),
                         conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    await svc.transfer_owner(conn, actor, workspace_id, project_id, body.user_id, body.previous_owner_role)
    return await svc.get_project(conn, workspace_id, project_id, actor.id)


@router.get("/{project_id}/members")
async def members(workspace_id: uuid.UUID, project_id: uuid.UUID, _: Actor = Depends(require("project.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_members(conn, project_id)


@router.post("/{project_id}/members", status_code=201)
async def add_member(workspace_id: uuid.UUID, project_id: uuid.UUID, body: ProjectMemberBody,
                     actor: Actor = Depends(require("project.members.manage")),
                     conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    await svc.add_member(conn, actor, workspace_id, project_id, body.user_id, body.role)
    return await svc.list_members(conn, project_id)


@router.delete("/{project_id}/members/{user_id}", status_code=204)
async def remove_member(workspace_id: uuid.UUID, project_id: uuid.UUID, user_id: uuid.UUID,
                        actor: Actor = Depends(require("project.members.manage")),
                        conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.remove_member(conn, actor, workspace_id, project_id, user_id)
    return Response(status_code=204)
