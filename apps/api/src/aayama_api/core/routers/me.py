"""/me, invitations, onboarding state, notifications, feature flags."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Body, Depends, Query
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import as_json, execute, fetch_all, fetch_one, get_conn
from aayama_api.core.errors import NotFound
from aayama_api.core.registry import get_registry
from aayama_api.core.schemas import MePatch, OnboardingPut
from aayama_api.core.services import organisations as orgs
from aayama_api.core.services import workspaces as wss

router = APIRouter(prefix="/api/v1", tags=["me"])


@router.get("/me")
async def me(actor: Actor = Depends(current_actor), conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    user = await fetch_one(conn, "select id, email, display_name, avatar_url, timezone, currency, created_at "
                                 "from core.users where id = :u", u=actor.id)
    onboarding = await fetch_one(conn, "select step, data, completed_at from core.onboarding_state where user_id = :u",
                                 u=actor.id)
    workspaces = await wss.list_my_workspaces(conn, actor.id)
    return {
        "user": user or {"id": actor.id, "email": actor.email},
        "organisations": await orgs.list_my_organisations(conn, actor.id),
        "workspaces": workspaces,
        "onboarding": onboarding or {"step": 1, "data": {}, "completed_at": None},
        "needs_onboarding": not workspaces and not (onboarding and onboarding["completed_at"]),
        "invitations": await orgs.my_invitations(conn, actor),
    }


@router.patch("/me")
async def patch_me(body: MePatch, actor: Actor = Depends(current_actor),
                   conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    changes = body.model_dump(exclude_unset=True)
    if changes:
        sets = ", ".join(f"{k} = :{k}" for k in changes)
        await execute(conn, f"update core.users set {sets} where id = :id", id=actor.id, **changes)
    row = await fetch_one(conn, "select id, email, display_name, avatar_url, timezone, currency from core.users "
                                "where id = :u", u=actor.id)
    return row or {}


@router.get("/me/invitations")
async def my_invitations(actor: Actor = Depends(current_actor),
                         conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await orgs.my_invitations(conn, actor)


@router.post("/me/invitations/{invitation_id}/accept")
async def accept_invitation(invitation_id: uuid.UUID, actor: Actor = Depends(current_actor),
                            conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await orgs.accept_invitation(conn, actor, invitation_id)


# --------------------------------------------------------------------------- onboarding
@router.get("/onboarding")
async def get_onboarding(actor: Actor = Depends(current_actor),
                         conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    row = await fetch_one(conn, "select step, data, completed_at from core.onboarding_state where user_id = :u",
                          u=actor.id)
    return row or {"step": 1, "data": {}, "completed_at": None}


@router.put("/onboarding")
async def put_onboarding(body: OnboardingPut, actor: Actor = Depends(current_actor),
                         conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into core.onboarding_state (user_id, step, data) values (:u, :s, cast(:d as jsonb))
           on conflict (user_id) do update set step = excluded.step, data = excluded.data, updated_at = now()
           returning step, data, completed_at""",
        u=actor.id, s=body.step, d=as_json(body.data),
    )
    assert row is not None
    return row


@router.post("/onboarding/complete")
async def complete_onboarding(actor: Actor = Depends(current_actor),
                              conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into core.onboarding_state (user_id, step, completed_at) values (:u, 8, now())
           on conflict (user_id) do update set step = 8, completed_at = coalesce(core.onboarding_state.completed_at, now())
           returning step, data, completed_at""",
        u=actor.id,
    )
    assert row is not None
    return row


# --------------------------------------------------------------------------- notifications
@router.get("/notifications")
async def notifications(unread_only: bool = False, limit: int = Query(30, le=100),
                        actor: Actor = Depends(current_actor),
                        conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    """Newest first. Each item: id, type, title, body, link, workspace_id, workspace_slug, created_at,
    read_at, read (bool) and actor ({id, display_name, avatar_url} or null for system notifications)."""
    items = await fetch_all(
        conn,
        """select n.id, n.user_id, n.workspace_id, n.type, n.title, n.body, n.link, n.read_at, n.created_at,
                  n.actor_id, n.read_at is not null as read, w.slug as workspace_slug,
                  case when a.id is null then null else jsonb_build_object(
                    'id', a.id, 'display_name', a.display_name, 'avatar_url', a.avatar_url) end as actor
           from core.notifications n
           left join core.workspaces w on w.id = n.workspace_id
           left join core.users a on a.id = n.actor_id
           where n.user_id = :u and (not :uo or n.read_at is null) order by n.created_at desc, n.id desc limit :l""",
        u=actor.id, uo=unread_only, l=limit,
    )
    unread = await fetch_one(conn, "select count(*) as n from core.notifications where user_id = :u and read_at is null",
                             u=actor.id)
    return {"items": items, "unread": unread["n"] if unread else 0}


@router.post("/notifications/read")
async def mark_read(ids: list[uuid.UUID] | None = Body(default=None, embed=True), actor: Actor = Depends(current_actor),
                    conn: AsyncConnection = Depends(get_conn)) -> dict[str, int]:
    n = await execute(
        conn,
        """update core.notifications set read_at = now() where user_id = :u and read_at is null
           and (cast(:ids as uuid[]) is null or id = any(:ids))""",
        u=actor.id, ids=ids,
    )
    return {"updated": n}


@router.post("/notifications/{notification_id}/read")
async def mark_one_read(notification_id: uuid.UUID, actor: Actor = Depends(current_actor),
                        conn: AsyncConnection = Depends(get_conn)) -> dict[str, int]:
    """Mark a single notification read (idempotent). 404 if it is not the caller's."""
    exists = await fetch_one(conn, "select read_at from core.notifications where id = :id and user_id = :u",
                             id=notification_id, u=actor.id)
    if exists is None:
        raise NotFound("Notification not found")
    n = await execute(conn, """update core.notifications set read_at = now()
                               where id = :id and user_id = :u and read_at is null""", id=notification_id, u=actor.id)
    return {"updated": n}


# --------------------------------------------------------------------------- catalogue + flags
@router.get("/modules")
async def module_catalogue(_: Actor = Depends(current_actor)) -> list[dict[str, Any]]:
    """Every module the platform knows about (manifest data, for the picker)."""
    return [m.model_dump(mode="json") for m in get_registry().manifests()]


@router.get("/feature-flags")
async def feature_flags(workspace_id: uuid.UUID | None = None, actor: Actor = Depends(current_actor),
                        conn: AsyncConnection = Depends(get_conn)) -> dict[str, bool]:
    rows = await fetch_all(
        conn,
        """select f.key,
             coalesce(
               (select enabled from core.feature_flag_overrides o where o.flag_key = f.key and o.user_id = :u limit 1),
               (select enabled from core.feature_flag_overrides o where o.flag_key = f.key
                  and o.workspace_id = cast(:w as uuid) and o.user_id is null limit 1),
               f.enabled_default) as enabled
           from core.feature_flags f""",
        u=actor.id, w=workspace_id,
    )
    return {r["key"]: r["enabled"] for r in rows}
