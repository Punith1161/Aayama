"""Workspace routes: CRUD, members, module management, audit."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import fetch_all, get_conn
from aayama_api.core.errors import Forbidden, NotFound
from aayama_api.core.permissions.authorizer import Authorizer, Resource, get_authorizer, require
from aayama_api.core.registry import get_registry
from aayama_api.core.schemas import (
    DecisionBody,
    DeleteConfirm,
    ModulePurge,
    ModuleRequest,
    ModuleSettings,
    ModuleToggle,
    WorkspaceCreate,
    WorkspaceMemberBody,
    WorkspacePatch,
)
from aayama_api.core.services import workspaces as svc

router = APIRouter(prefix="/api/v1/workspaces", tags=["workspaces"])


@router.get("")
async def list_workspaces(actor: Actor = Depends(current_actor),
                          conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_my_workspaces(conn, actor.id)


@router.post("", status_code=201)
async def create_workspace(body: WorkspaceCreate, actor: Actor = Depends(current_actor),
                           conn: AsyncConnection = Depends(get_conn),
                           authz: Authorizer = Depends(get_authorizer)) -> dict[str, Any]:
    if body.org_id:
        await authz.ensure(actor, "org.workspaces.create", Resource(org_id=body.org_id))
    data = body.model_dump()
    return await svc.create_workspace(conn, get_registry(), actor, **data)


@router.get("/deleted")
async def deleted(actor: Actor = Depends(current_actor),
                  conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_deleted(conn, actor.id)


@router.get("/by-slug/{slug}")
async def by_slug(slug: str, actor: Actor = Depends(current_actor),
                  conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    ws_id, redirected = await svc.resolve_slug(conn, slug)
    if ws_id is None:
        raise NotFound("Workspace not found")
    ws = await svc.get_workspace(conn, ws_id, actor.id)
    return {**ws, "redirected": redirected}


@router.get("/{workspace_id}")
async def get_workspace(workspace_id: uuid.UUID, actor: Actor = Depends(current_actor),
                        conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.get_workspace(conn, workspace_id, actor.id)


@router.patch("/{workspace_id}")
async def patch_workspace(workspace_id: uuid.UUID, body: WorkspacePatch,
                          actor: Actor = Depends(require("workspace.update")),
                          conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    await svc.update_workspace(conn, actor, workspace_id, body.model_dump(exclude_unset=True))
    return await svc.get_workspace(conn, workspace_id, actor.id)


@router.post("/{workspace_id}/archive")
async def archive(workspace_id: uuid.UUID, actor: Actor = Depends(current_actor),
                  conn: AsyncConnection = Depends(get_conn),
                  authz: Authorizer = Depends(get_authorizer)) -> dict[str, Any]:
    # Archiving itself is allowed on an archived workspace (to unarchive), so check role directly.
    rs = await authz.roles(actor.id, Resource(workspace_id=workspace_id))
    if rs.workspace_role is None:
        raise NotFound("Workspace not found")
    if rs.workspace_role != "manager":
        raise Forbidden("Only workspace managers can archive")
    await svc.set_archived(conn, actor, workspace_id, True)
    return await svc.get_workspace(conn, workspace_id, actor.id)


@router.post("/{workspace_id}/unarchive")
async def unarchive(workspace_id: uuid.UUID, actor: Actor = Depends(current_actor),
                    conn: AsyncConnection = Depends(get_conn),
                    authz: Authorizer = Depends(get_authorizer)) -> dict[str, Any]:
    rs = await authz.roles(actor.id, Resource(workspace_id=workspace_id))
    if rs.workspace_role is None:
        raise NotFound("Workspace not found")
    if rs.workspace_role != "manager":
        raise Forbidden("Only workspace managers can unarchive")
    await svc.set_archived(conn, actor, workspace_id, False)
    return await svc.get_workspace(conn, workspace_id, actor.id)


@router.delete("/{workspace_id}", status_code=204)
async def delete_workspace(workspace_id: uuid.UUID, body: DeleteConfirm,
                           actor: Actor = Depends(require("workspace.delete")),
                           conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.soft_delete(conn, actor, workspace_id, body.confirm_name)
    return Response(status_code=204)


@router.post("/{workspace_id}/restore")
async def restore(workspace_id: uuid.UUID, actor: Actor = Depends(current_actor),
                  conn: AsyncConnection = Depends(get_conn)) -> dict[str, str]:
    await svc.restore(conn, actor, workspace_id)
    return {"status": "restored"}


# --------------------------------------------------------------------------- members
@router.get("/{workspace_id}/members")
async def members(workspace_id: uuid.UUID, _: Actor = Depends(require("workspace.members.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_members(conn, workspace_id)


@router.post("/{workspace_id}/members", status_code=201)
async def add_member(workspace_id: uuid.UUID, body: WorkspaceMemberBody,
                     actor: Actor = Depends(require("workspace.members.manage")),
                     conn: AsyncConnection = Depends(get_conn)) -> dict[str, str]:
    await svc.add_member(conn, actor, workspace_id, body.user_id, body.role)
    return {"status": "added"}


@router.delete("/{workspace_id}/members/{user_id}", status_code=204)
async def remove_member(workspace_id: uuid.UUID, user_id: uuid.UUID,
                        actor: Actor = Depends(require("workspace.members.manage")),
                        conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.remove_member(conn, actor, workspace_id, user_id)
    return Response(status_code=204)


# --------------------------------------------------------------------------- modules
@router.get("/{workspace_id}/modules")
async def modules(workspace_id: uuid.UUID, _: Actor = Depends(require("workspace.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.workspace_modules(conn, get_registry(), workspace_id)


@router.put("/{workspace_id}/modules/{module_key}")
async def toggle_module(workspace_id: uuid.UUID, module_key: str, body: ModuleToggle,
                        actor: Actor = Depends(require("workspace.modules.manage")),
                        conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    reg = get_registry()
    if body.enabled:
        changed = await svc.enable_module(conn, reg, actor, workspace_id, module_key)
    else:
        changed = await svc.disable_module(conn, reg, actor, workspace_id, module_key)
    return {"changed": changed, "modules": await svc.workspace_modules(conn, reg, workspace_id)}


@router.put("/{workspace_id}/modules/{module_key}/settings")
async def module_settings(workspace_id: uuid.UUID, module_key: str, body: ModuleSettings,
                          actor: Actor = Depends(require("workspace.modules.manage")),
                          conn: AsyncConnection = Depends(get_conn)) -> dict[str, str]:
    await svc.update_module_settings(conn, actor, workspace_id, module_key, body.settings)
    return {"status": "saved"}


@router.post("/{workspace_id}/modules/{module_key}/purge", status_code=204)
async def purge_module(workspace_id: uuid.UUID, module_key: str, body: ModulePurge,
                       actor: Actor = Depends(require("workspace.modules.manage")),
                       conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.purge_module(conn, get_registry(), actor, workspace_id, module_key, body.confirm)
    return Response(status_code=204)


@router.get("/{workspace_id}/module-requests")
async def module_requests(workspace_id: uuid.UUID, _: Actor = Depends(require("workspace.modules.manage")),
                          conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_module_requests(conn, workspace_id)


@router.post("/{workspace_id}/module-requests", status_code=201)
async def request_module(workspace_id: uuid.UUID, body: ModuleRequest,
                         actor: Actor = Depends(require("workspace.modules.request")),
                         conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.request_module_change(conn, get_registry(), actor, workspace_id, body.module_key, body.enable)


@router.post("/{workspace_id}/module-requests/{request_id}")
async def decide_module_request(workspace_id: uuid.UUID, request_id: uuid.UUID, body: DecisionBody,
                                actor: Actor = Depends(require("workspace.modules.manage")),
                                conn: AsyncConnection = Depends(get_conn)) -> dict[str, str]:
    await svc.decide_module_request(conn, get_registry(), actor, workspace_id, request_id, body.approve)
    return {"status": "approved" if body.approve else "rejected"}


@router.get("/{workspace_id}/permissions")
async def my_permissions(workspace_id: uuid.UUID, project_id: uuid.UUID | None = None,
                         actor: Actor = Depends(current_actor),
                         authz: Authorizer = Depends(get_authorizer)) -> dict[str, Any]:
    """Capabilities the caller holds here — drives the frontend `usePermission` hook."""
    from aayama_api.core.permissions.policies import POLICIES, decide
    rs = await authz.roles(actor.id, Resource(workspace_id=workspace_id, project_id=project_id))
    if rs.workspace_role is None and rs.project_role is None:
        from aayama_api.core.db import fetch_val
        guest = await fetch_val(authz.conn, """select exists (select 1 from core.projects p where p.workspace_id = :w
                                              and core.has_project_role(p.id, 'viewer', :u))""", w=workspace_id, u=actor.id)
        if not guest:
            raise NotFound("Workspace not found")
    caps = [c.key for c in POLICIES.all() if c.scope != "org" and decide(c, rs)]
    return {"workspace_role": rs.workspace_role, "project_role": rs.project_role, "org_role": rs.org_role,
            "archived": rs.workspace_archived, "capabilities": caps}


@router.get("/{workspace_id}/audit")
async def audit_log(workspace_id: uuid.UUID, limit: int = Query(50, le=200),
                    _: Actor = Depends(require("workspace.audit.read")),
                    conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select a.*, u.display_name as actor_name from core.audit_log a left join core.users u on u.id = a.actor_id
           where a.workspace_id = :w order by a.created_at desc limit :l""",
        w=workspace_id, l=limit,
    )
