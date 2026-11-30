"""Organisation routes: CRUD, members, join codes, join requests, invitations, audit."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import fetch_all, get_conn
from aayama_api.core.errors import NotFound
from aayama_api.core.permissions.authorizer import require
from aayama_api.core.schemas import (
    DecisionBody,
    InviteBody,
    JoinBody,
    JoinCodeCreate,
    OrgCreate,
    OrgPatch,
    RoleBody,
    TransferBody,
)
from aayama_api.core.services import organisations as svc

router = APIRouter(prefix="/api/v1/organisations", tags=["organisations"])


@router.get("")
async def list_orgs(actor: Actor = Depends(current_actor),
                    conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_my_organisations(conn, actor.id)


@router.post("", status_code=201)
async def create_org(body: OrgCreate, actor: Actor = Depends(current_actor),
                     conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.create_organisation(conn, actor, body.name, body.logo_url)


@router.post("/join/preview")
async def join_preview(body: JoinBody, actor: Actor = Depends(current_actor),
                       conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.preview_join(conn, actor, body.code)


@router.post("/join")
async def join(body: JoinBody, actor: Actor = Depends(current_actor),
               conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.redeem_join_code(conn, actor, body.code)


@router.get("/by-slug/{slug}")
async def by_slug(slug: str, actor: Actor = Depends(current_actor),
                  conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    org_id, redirected = await svc.resolve_org_slug(conn, slug)
    if org_id is None:
        raise NotFound("Organisation not found")
    org = await svc.get_organisation(conn, org_id, actor.id)
    return {**org, "redirected": redirected}


@router.get("/{org_id}")
async def get_org(org_id: uuid.UUID, actor: Actor = Depends(require("org.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    org = await svc.get_organisation(conn, org_id, actor.id)
    org["workspaces"] = await fetch_all(
        conn,
        """select id, name, slug, color, icon, description, archived_at, core.workspace_role(id, :u) as role
           from core.workspaces where org_id = :o and deleted_at is null order by name""",
        o=org_id, u=actor.id,
    )
    return org


@router.patch("/{org_id}")
async def patch_org(org_id: uuid.UUID, body: OrgPatch, actor: Actor = Depends(require("org.update")),
                    conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    await svc.update_organisation(conn, actor, org_id, body.model_dump(exclude_unset=True))
    return await svc.get_organisation(conn, org_id, actor.id)


@router.delete("/{org_id}", status_code=204)
async def delete_org(org_id: uuid.UUID, actor: Actor = Depends(require("org.delete")),
                     conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.delete_organisation(conn, actor, org_id)
    return Response(status_code=204)


@router.put("/{org_id}/owner")
async def transfer(org_id: uuid.UUID, body: TransferBody, actor: Actor = Depends(require("org.transfer")),
                   conn: AsyncConnection = Depends(get_conn)) -> dict[str, str]:
    await svc.transfer_ownership(conn, actor, org_id, body.user_id)
    return {"status": "transferred"}


# --------------------------------------------------------------------------- members
@router.get("/{org_id}/members")
async def members(org_id: uuid.UUID, _: Actor = Depends(require("org.members.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_members(conn, org_id)


@router.patch("/{org_id}/members/{user_id}")
async def change_role(org_id: uuid.UUID, user_id: uuid.UUID, body: RoleBody,
                      actor: Actor = Depends(require("org.members.manage")),
                      conn: AsyncConnection = Depends(get_conn)) -> dict[str, str]:
    await svc.change_member_role(conn, actor, org_id, user_id, body.role)
    return {"status": "updated"}


@router.delete("/{org_id}/members/{user_id}", status_code=204)
async def remove_member(org_id: uuid.UUID, user_id: uuid.UUID, actor: Actor = Depends(require("org.members.manage")),
                        conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.remove_member(conn, actor, org_id, user_id)
    return Response(status_code=204)


@router.post("/{org_id}/leave", status_code=204)
async def leave(org_id: uuid.UUID, actor: Actor = Depends(require("org.read")),
                conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.remove_member(conn, actor, org_id, actor.id)
    return Response(status_code=204)


@router.get("/{org_id}/members/{user_id}/owned-projects")
async def owned_projects(org_id: uuid.UUID, user_id: uuid.UUID, _: Actor = Depends(require("org.members.manage")),
                         conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.owned_projects_in_org(conn, org_id, user_id)


# --------------------------------------------------------------------------- join codes
@router.get("/{org_id}/join-codes")
async def list_codes(org_id: uuid.UUID, _: Actor = Depends(require("org.codes.manage")),
                     conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_join_codes(conn, org_id)


@router.post("/{org_id}/join-codes", status_code=201)
async def create_code(org_id: uuid.UUID, body: JoinCodeCreate, actor: Actor = Depends(require("org.codes.manage")),
                      conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.create_join_code(conn, actor, org_id, **body.model_dump())


@router.post("/{org_id}/join-codes/{code_id}/rotate", status_code=201)
async def rotate_code(org_id: uuid.UUID, code_id: uuid.UUID, actor: Actor = Depends(require("org.codes.manage")),
                      conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.rotate_join_code(conn, actor, org_id, code_id)


@router.delete("/{org_id}/join-codes/{code_id}", status_code=204)
async def revoke_code(org_id: uuid.UUID, code_id: uuid.UUID, actor: Actor = Depends(require("org.codes.manage")),
                      conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.revoke_join_code(conn, actor, org_id, code_id)
    return Response(status_code=204)


@router.get("/{org_id}/join-requests")
async def join_requests(org_id: uuid.UUID, _: Actor = Depends(require("org.members.manage")),
                        conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_join_requests(conn, org_id)


@router.post("/{org_id}/join-requests/{request_id}")
async def decide(org_id: uuid.UUID, request_id: uuid.UUID, body: DecisionBody,
                 actor: Actor = Depends(require("org.members.manage")),
                 conn: AsyncConnection = Depends(get_conn)) -> dict[str, str]:
    await svc.decide_join_request(conn, actor, org_id, request_id, body.approve)
    return {"status": "approved" if body.approve else "rejected"}


# --------------------------------------------------------------------------- invitations
@router.post("/{org_id}/invitations", status_code=201)
async def invite(org_id: uuid.UUID, body: InviteBody, actor: Actor = Depends(require("org.members.manage")),
                 conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.invite(conn, actor, org_id, [str(e) for e in body.emails], body.role, body.workspace_ids)


@router.get("/{org_id}/invitations")
async def invitations(org_id: uuid.UUID, _: Actor = Depends(require("org.members.manage")),
                      conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await fetch_all(conn, "select id, email, role, expires_at, accepted_at, revoked_at, created_at "
                                 "from core.invitations where org_id = :o order by created_at desc", o=org_id)


@router.get("/{org_id}/audit")
async def audit_log(org_id: uuid.UUID, limit: int = Query(50, le=200),
                    _: Actor = Depends(require("org.audit.read")),
                    conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select a.*, u.display_name as actor_name from core.audit_log a left join core.users u on u.id = a.actor_id
           where a.org_id = :o order by a.created_at desc limit :l""",
        o=org_id, l=limit,
    )
