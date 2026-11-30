"""Organisations, memberships, join codes (hashed, rate-limited), join requests, invitations."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.audit import audit, notify
from aayama_api.core.auth import Actor
from aayama_api.core.db import execute, fetch_all, fetch_one, fetch_val, get_engine
from aayama_api.core.errors import Conflict, Forbidden, NotFound, RateLimited, ValidationFailed
from aayama_api.core.events import publish
from aayama_api.core.slugs import record_redirect, unique_global_slug
from aayama_api.settings import get_settings

CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"   # no 0/O/1/I
ORG_ROLE_TO_WS_ROLE = {"owner": "manager", "admin": "manager", "member": "editor"}


# --------------------------------------------------------------------------- join codes
def code_prefix(slug: str) -> str:
    letters = re.sub(r"[^A-Z]", "", slug.upper())
    return (letters + "XXX")[:3]


def generate_code(slug: str) -> str:
    body = "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
    return f"{code_prefix(slug)}-{body[:4]}-{body[4:]}"


def normalise_code(code: str) -> str:
    raw = re.sub(r"[^A-Za-z0-9]", "", code).upper()
    if len(raw) != 11:
        return raw
    return f"{raw[:3]}-{raw[3:7]}-{raw[7:]}"


def hash_code(code: str) -> str:
    pepper = get_settings().join_code_pepper.encode()
    return hmac.new(pepper, normalise_code(code).encode(), hashlib.sha256).hexdigest()


def code_hint(code: str) -> str:
    return f"{code[:3]}-••••-••{code[-2:]}"


async def _record_attempt(user_id: uuid.UUID, ip: str | None, success: bool) -> None:
    # Separate transaction: the attempt must be stored even when the request fails.
    async with get_engine().begin() as c:
        await execute(c, "insert into core.join_code_attempts (user_id, ip, success) values (:u, cast(:ip as inet), :s)",
                      u=user_id, ip=ip, s=success)


async def _check_rate_limit(conn: AsyncConnection, actor: Actor) -> None:
    s = get_settings()
    since = datetime.now(UTC) - timedelta(seconds=s.join_code_rate_window_seconds)
    row = await fetch_one(
        conn,
        """select count(*) filter (where user_id = :u) as by_user,
                  count(*) filter (where cast(:ip as inet) is not null and ip = cast(:ip as inet)) as by_ip
           from core.join_code_attempts where success = false and created_at > :since""",
        since=since, u=actor.id, ip=actor.ip,
    )
    assert row is not None
    if row["by_user"] >= s.join_code_rate_limit or row["by_ip"] >= s.join_code_ip_rate_limit:
        raise RateLimited("Too many incorrect codes. Wait a few minutes and try again.",
                          retry_after=s.join_code_rate_window_seconds)


async def _find_valid_code(conn: AsyncConnection, actor: Actor, code: str) -> dict[str, Any]:
    await _check_rate_limit(conn, actor)
    row = await fetch_one(
        conn,
        """select jc.*, o.name as org_name, o.slug as org_slug, o.logo_url from core.join_codes jc
           join core.organisations o on o.id = jc.org_id and o.deleted_at is null
           where jc.code_hash = :h and jc.revoked_at is null
             and (jc.expires_at is null or jc.expires_at > now())
             and (jc.max_uses is null or jc.use_count < jc.max_uses)""",
        h=hash_code(code),
    )
    if row is None:
        await _record_attempt(actor.id, actor.ip, False)
        raise NotFound("That code is not valid. Check it with your organisation admin.")
    return row


async def create_join_code(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, *, default_role: str = "member",
                           default_workspace_ids: list[uuid.UUID] | None = None, requires_approval: bool = False,
                           max_uses: int | None = None, expires_in_days: int | None = 30) -> dict[str, Any]:
    org = await fetch_one(conn, "select slug from core.organisations where id = :o", o=org_id)
    if org is None:
        raise NotFound("Organisation not found")
    ws_ids = default_workspace_ids or []
    if ws_ids:
        valid = await fetch_val(conn, "select count(*) from core.workspaces where org_id = :o and id = any(:ids) "
                                      "and deleted_at is null", o=org_id, ids=ws_ids)
        if valid != len(set(ws_ids)):
            raise ValidationFailed("default_workspace_ids must be workspaces of this organisation")
    code = generate_code(org["slug"])
    expires = datetime.now(UTC) + timedelta(days=expires_in_days) if expires_in_days else None
    row = await fetch_one(
        conn,
        """insert into core.join_codes (org_id, code_hash, code_hint, default_role, default_workspace_ids,
             requires_approval, max_uses, expires_at, created_by)
           values (:o, :h, :hint, :r, :ws, :ra, :mu, :exp, :u) returning *""",
        o=org_id, h=hash_code(code), hint=code_hint(code), r=default_role, ws=ws_ids, ra=requires_approval,
        mu=max_uses, exp=expires, u=actor.id,
    )
    assert row is not None
    await audit(conn, action="org.join_code.created", entity_type="join_code", entity_id=row["id"], actor_id=actor.id,
                org_id=org_id, data={"default_role": default_role, "requires_approval": requires_approval}, ip=actor.ip)
    return {**_public_code(row), "code": code}   # plain code returned ONCE


def _public_code(row: dict[str, Any]) -> dict[str, Any]:
    return {k: row[k] for k in ("id", "org_id", "code_hint", "default_role", "default_workspace_ids",
                                "requires_approval", "max_uses", "use_count", "expires_at", "revoked_at",
                                "created_at")}


async def list_join_codes(conn: AsyncConnection, org_id: uuid.UUID) -> list[dict[str, Any]]:
    rows = await fetch_all(conn, "select * from core.join_codes where org_id = :o order by created_at desc", o=org_id)
    return [_public_code(r) for r in rows]


async def revoke_join_code(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, code_id: uuid.UUID) -> None:
    n = await execute(conn, "update core.join_codes set revoked_at = now() where id = :c and org_id = :o "
                            "and revoked_at is null", c=code_id, o=org_id)
    if not n:
        raise NotFound("Join code not found")
    await audit(conn, action="org.join_code.revoked", entity_type="join_code", entity_id=code_id, actor_id=actor.id,
                org_id=org_id, ip=actor.ip)


async def rotate_join_code(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, code_id: uuid.UUID) -> dict[str, Any]:
    old = await fetch_one(conn, "select * from core.join_codes where id = :c and org_id = :o", c=code_id, o=org_id)
    if old is None:
        raise NotFound("Join code not found")
    await execute(conn, "update core.join_codes set revoked_at = now() where id = :c and revoked_at is null", c=code_id)
    days = None
    if old["expires_at"] is not None:
        days = max(1, (old["expires_at"] - old["created_at"]).days)
    new = await create_join_code(conn, actor, org_id, default_role=old["default_role"],
                                 default_workspace_ids=list(old["default_workspace_ids"]),
                                 requires_approval=old["requires_approval"], max_uses=old["max_uses"],
                                 expires_in_days=days)
    await audit(conn, action="org.join_code.rotated", entity_type="join_code", entity_id=code_id, actor_id=actor.id,
                org_id=org_id, data={"new_code_id": str(new["id"])}, ip=actor.ip)
    return new


async def preview_join(conn: AsyncConnection, actor: Actor, code: str) -> dict[str, Any]:
    row = await _find_valid_code(conn, actor, code)
    members = await fetch_val(conn, "select count(*) from core.organisation_members where org_id = :o", o=row["org_id"])
    workspaces = await fetch_all(conn, "select id, name, slug from core.workspaces where id = any(:ids) "
                                       "and deleted_at is null order by name", ids=list(row["default_workspace_ids"]))
    already = await fetch_val(conn, "select role from core.organisation_members where org_id = :o and user_id = :u",
                              o=row["org_id"], u=actor.id)
    return {
        "organisation": {"id": row["org_id"], "name": row["org_name"], "slug": row["org_slug"],
                         "logo_url": row["logo_url"], "member_count": members},
        "role": row["default_role"], "workspaces": workspaces, "requires_approval": row["requires_approval"],
        "already_member": already is not None,
    }


async def add_org_member(conn: AsyncConnection, org_id: uuid.UUID, user_id: uuid.UUID, role: str,
                         workspace_ids: list[uuid.UUID]) -> None:
    await execute(conn, "insert into core.organisation_members (org_id, user_id, role) values (:o, :u, :r) "
                        "on conflict (org_id, user_id) do nothing", o=org_id, u=user_id, r=role)
    ws_role = ORG_ROLE_TO_WS_ROLE.get(role)
    if ws_role and workspace_ids:
        await execute(
            conn,
            """insert into core.workspace_members (workspace_id, user_id, role)
               select id, :u, :r from core.workspaces where id = any(:ids) and org_id = :o and deleted_at is null
               on conflict (workspace_id, user_id) do nothing""",
            u=user_id, r=ws_role, ids=workspace_ids, o=org_id,
        )


async def redeem_join_code(conn: AsyncConnection, actor: Actor, code: str) -> dict[str, Any]:
    row = await _find_valid_code(conn, actor, code)
    org_id = row["org_id"]
    if await fetch_val(conn, "select 1 from core.organisation_members where org_id = :o and user_id = :u",
                       o=org_id, u=actor.id):
        raise Conflict("You are already a member of this organisation")
    # Lock the code row so max_uses cannot be exceeded under concurrency.
    locked = await fetch_one(conn, "select use_count, max_uses from core.join_codes where id = :c for update", c=row["id"])
    assert locked is not None
    if locked["max_uses"] is not None and locked["use_count"] >= locked["max_uses"]:
        raise NotFound("That code has been used up")
    await execute(conn, "update core.join_codes set use_count = use_count + 1 where id = :c", c=row["id"])
    await _record_attempt(actor.id, actor.ip, True)
    if row["requires_approval"]:
        req = await fetch_one(
            conn,
            """insert into core.join_requests (org_id, user_id, join_code_id) values (:o, :u, :c)
               on conflict (org_id, user_id) where status = 'pending' do update set join_code_id = excluded.join_code_id
               returning id""",
            o=org_id, u=actor.id, c=row["id"],
        )
        assert req is not None
        await audit(conn, action="org.join_code.redeemed", entity_type="join_request", entity_id=req["id"],
                    actor_id=actor.id, org_id=org_id, data={"pending_approval": True}, ip=actor.ip)
        admins = await fetch_all(conn, "select user_id from core.organisation_members where org_id = :o "
                                       "and role in ('owner','admin')", o=org_id)
        for a in admins:
            await notify(conn, user_id=a["user_id"], type="org.join_request", title="New join request",
                         body=f"{actor.email} asked to join {row['org_name']}", link=f"/o/{row['org_slug']}/members")
        return {"status": "pending", "organisation": {"id": org_id, "name": row["org_name"], "slug": row["org_slug"]}}
    await add_org_member(conn, org_id, actor.id, row["default_role"], list(row["default_workspace_ids"]))
    await audit(conn, action="org.join_code.redeemed", entity_type="organisation", entity_id=org_id, actor_id=actor.id,
                org_id=org_id, data={"role": row["default_role"], "join_code_id": str(row["id"])}, ip=actor.ip)
    await publish(conn, "org.member_joined", {"org_id": str(org_id), "user_id": str(actor.id),
                                              "role": row["default_role"]}, workspace_id=None, actor_id=actor.id)
    return {"status": "joined", "role": row["default_role"],
            "organisation": {"id": org_id, "name": row["org_name"], "slug": row["org_slug"]}}


async def list_join_requests(conn: AsyncConnection, org_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select r.id, r.user_id, r.status, r.created_at, u.email, u.display_name, u.avatar_url,
                  jc.default_role, jc.default_workspace_ids
           from core.join_requests r join core.users u on u.id = r.user_id
           left join core.join_codes jc on jc.id = r.join_code_id
           where r.org_id = :o and r.status = 'pending' order by r.created_at""",
        o=org_id,
    )


async def decide_join_request(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, request_id: uuid.UUID,
                              approve: bool) -> None:
    req = await fetch_one(
        conn,
        """select r.*, jc.default_role, jc.default_workspace_ids from core.join_requests r
           left join core.join_codes jc on jc.id = r.join_code_id
           where r.id = :r and r.org_id = :o and r.status = 'pending' for update of r""",
        r=request_id, o=org_id,
    )
    if req is None:
        raise NotFound("Join request not found")
    status = "approved" if approve else "rejected"
    await execute(conn, "update core.join_requests set status = :s, decided_by = :u, decided_at = now() where id = :r",
                  s=status, u=actor.id, r=request_id)
    if approve:
        await add_org_member(conn, org_id, req["user_id"], req["default_role"] or "member",
                             list(req["default_workspace_ids"] or []))
    await audit(conn, action=f"org.join_request.{status}", entity_type="join_request", entity_id=request_id,
                actor_id=actor.id, org_id=org_id, data={"user_id": str(req["user_id"])}, ip=actor.ip)
    await notify(conn, user_id=req["user_id"], type="org.join_request", title=f"Join request {status}")


# --------------------------------------------------------------------------- organisations
async def create_organisation(conn: AsyncConnection, actor: Actor, name: str, logo_url: str | None = None,
                              create_code: bool = True) -> dict[str, Any]:
    slug = await unique_global_slug(conn, "core.organisations", name)
    org = await fetch_one(
        conn, "insert into core.organisations (name, slug, logo_url, owner_id) values (:n, :s, :l, :u) returning *",
        n=name.strip(), s=slug, l=logo_url, u=actor.id,
    )
    assert org is not None
    await execute(conn, "insert into core.organisation_members (org_id, user_id, role) values (:o, :u, 'owner')",
                  o=org["id"], u=actor.id)
    await audit(conn, action="org.created", entity_type="organisation", entity_id=org["id"], actor_id=actor.id,
                org_id=org["id"], data={"name": name}, ip=actor.ip)
    result: dict[str, Any] = {**org, "role": "owner"}
    if create_code:
        result["join_code"] = await create_join_code(conn, actor, org["id"])
    return result


async def list_my_organisations(conn: AsyncConnection, user_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select o.id, o.name, o.slug, o.logo_url, o.owner_id, o.created_at, m.role,
                  (select count(*) from core.organisation_members x where x.org_id = o.id) as member_count
           from core.organisations o join core.organisation_members m on m.org_id = o.id and m.user_id = :u
           where o.deleted_at is null order by o.name""",
        u=user_id,
    )


async def get_organisation(conn: AsyncConnection, org_id: uuid.UUID, user_id: uuid.UUID) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """select o.*, m.role, (select count(*) from core.organisation_members x where x.org_id = o.id) as member_count
           from core.organisations o join core.organisation_members m on m.org_id = o.id and m.user_id = :u
           where o.id = :o and o.deleted_at is null""",
        o=org_id, u=user_id,
    )
    if row is None:
        raise NotFound("Organisation not found")
    return row


async def resolve_org_slug(conn: AsyncConnection, slug: str) -> tuple[uuid.UUID | None, bool]:
    """Returns (org_id, redirected)."""
    oid = await fetch_val(conn, "select id from core.organisations where slug = :s and deleted_at is null", s=slug)
    if oid:
        return oid, False
    from aayama_api.core.slugs import resolve_redirect
    return await resolve_redirect(conn, "organisation", slug), True


async def update_organisation(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, changes: dict[str, Any]) -> None:
    if "slug" in changes:
        old = await fetch_val(conn, "select slug from core.organisations where id = :o", o=org_id)
        if old != changes["slug"]:
            if await fetch_val(conn, "select 1 from core.organisations where slug = :s", s=changes["slug"]):
                raise Conflict("That URL is taken")
            await record_redirect(conn, "organisation", org_id, old)
    sets = ", ".join(f"{k} = :{k}" for k in changes)
    if sets:
        await execute(conn, f"update core.organisations set {sets} where id = :id", id=org_id, **changes)
        await audit(conn, action="org.updated", entity_type="organisation", entity_id=org_id, actor_id=actor.id,
                    org_id=org_id, data={k: str(v) for k, v in changes.items()}, ip=actor.ip)


async def delete_organisation(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID) -> None:
    await execute(conn, "update core.organisations set deleted_at = now() where id = :o", o=org_id)
    await execute(conn, "update core.workspaces set deleted_at = now() where org_id = :o and deleted_at is null", o=org_id)
    await audit(conn, action="org.deleted", entity_type="organisation", entity_id=org_id, actor_id=actor.id,
                org_id=org_id, ip=actor.ip)


async def list_members(conn: AsyncConnection, org_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select m.user_id, m.role, m.joined_at, u.email, u.display_name, u.avatar_url
           from core.organisation_members m join core.users u on u.id = m.user_id
           where m.org_id = :o
           order by array_position(array['owner','admin','member','guest'], m.role), u.display_name""",
        o=org_id,
    )


async def change_member_role(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, user_id: uuid.UUID,
                             role: str) -> None:
    current = await fetch_val(conn, "select role from core.organisation_members where org_id = :o and user_id = :u",
                              o=org_id, u=user_id)
    if current is None:
        raise NotFound("Member not found")
    if current == "owner" or role == "owner":
        raise Conflict("Use ownership transfer to change the owner")
    actor_role = await fetch_val(conn, "select role from core.organisation_members where org_id = :o and user_id = :u",
                                 o=org_id, u=actor.id)
    if role == "admin" and actor_role != "owner":
        raise Forbidden("Only the owner can make admins")
    await execute(conn, "update core.organisation_members set role = :r where org_id = :o and user_id = :u",
                  r=role, o=org_id, u=user_id)
    # Derived workspace roles follow the org role unless overridden.
    ws_role = ORG_ROLE_TO_WS_ROLE.get(role)
    if ws_role:
        await execute(
            conn,
            """update core.workspace_members wm set role = :r from core.workspaces w
               where w.id = wm.workspace_id and w.org_id = :o and wm.user_id = :u and wm.role_overridden = false""",
            r=ws_role, o=org_id, u=user_id,
        )
    else:  # guest: no workspace-wide access
        await execute(conn, """delete from core.workspace_members wm using core.workspaces w
                               where w.id = wm.workspace_id and w.org_id = :o and wm.user_id = :u""", o=org_id, u=user_id)
    await audit(conn, action="org.member.role_changed", entity_type="user", entity_id=user_id, actor_id=actor.id,
                org_id=org_id, data={"from": current, "to": role}, ip=actor.ip)


async def owned_projects_in_org(conn: AsyncConnection, org_id: uuid.UUID, user_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select p.id, p.name, p.slug, w.slug as workspace_slug from core.projects p
           join core.workspaces w on w.id = p.workspace_id
           where w.org_id = :o and p.owner_id = :u and w.deleted_at is null""",
        o=org_id, u=user_id,
    )


async def remove_member(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, user_id: uuid.UUID) -> None:
    role = await fetch_val(conn, "select role from core.organisation_members where org_id = :o and user_id = :u",
                           o=org_id, u=user_id)
    if role is None:
        raise NotFound("Member not found")
    if role == "owner":
        raise Conflict("Transfer organisation ownership before the owner leaves")
    owned = await owned_projects_in_org(conn, org_id, user_id)
    if owned:
        raise Conflict("Transfer ownership of their projects first", projects=[
            {"id": str(p["id"]), "name": p["name"], "workspace_slug": p["workspace_slug"], "slug": p["slug"]}
            for p in owned])
    await execute(conn, """delete from core.project_members pm using core.projects p, core.workspaces w
                           where pm.project_id = p.id and p.workspace_id = w.id and w.org_id = :o and pm.user_id = :u""",
                  o=org_id, u=user_id)
    await execute(conn, """delete from core.workspace_members wm using core.workspaces w
                           where wm.workspace_id = w.id and w.org_id = :o and wm.user_id = :u""", o=org_id, u=user_id)
    await execute(conn, "delete from core.organisation_members where org_id = :o and user_id = :u", o=org_id, u=user_id)
    await audit(conn, action="org.member.removed" if actor.id != user_id else "org.member.left", entity_type="user",
                entity_id=user_id, actor_id=actor.id, org_id=org_id, data={"role": role}, ip=actor.ip)


async def transfer_ownership(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, new_owner_id: uuid.UUID) -> None:
    role = await fetch_val(conn, "select role from core.organisation_members where org_id = :o and user_id = :u",
                           o=org_id, u=new_owner_id)
    if role is None or role == "guest":
        raise ValidationFailed("The new owner must be a member or admin of the organisation")
    await execute(conn, "update core.organisation_members set role = 'admin' where org_id = :o and role = 'owner'", o=org_id)
    await execute(conn, "update core.organisation_members set role = 'owner' where org_id = :o and user_id = :u",
                  o=org_id, u=new_owner_id)
    await execute(conn, "update core.organisations set owner_id = :u where id = :o", u=new_owner_id, o=org_id)
    await audit(conn, action="org.ownership_transferred", entity_type="organisation", entity_id=org_id,
                actor_id=actor.id, org_id=org_id, data={"from": str(actor.id), "to": str(new_owner_id)}, ip=actor.ip)


# --------------------------------------------------------------------------- invitations
async def invite(conn: AsyncConnection, actor: Actor, org_id: uuid.UUID, emails: list[str], role: str,
                 workspace_ids: list[uuid.UUID]) -> list[dict[str, Any]]:
    out = []
    org = await fetch_one(conn, "select name, slug from core.organisations where id = :o", o=org_id)
    assert org is not None
    for email in {e.strip().lower() for e in emails if e.strip()}:
        row = await fetch_one(
            conn,
            """insert into core.invitations (org_id, email, role, workspace_ids, invited_by)
               values (:o, :e, :r, :ws, :u)
               on conflict (org_id, lower(email)) where accepted_at is null and revoked_at is null
               do update set role = excluded.role, workspace_ids = excluded.workspace_ids,
                             expires_at = now() + interval '14 days'
               returning id, email, role, expires_at""",
            o=org_id, e=email, r=role, ws=workspace_ids, u=actor.id,
        )
        assert row is not None
        out.append(row)
        await audit(conn, action="org.invitation.created", entity_type="invitation", entity_id=row["id"],
                    actor_id=actor.id, org_id=org_id, data={"email": email, "role": role}, ip=actor.ip)
        await publish(conn, "org.invitation_created", {"invitation_id": str(row["id"]), "email": email,
                                                       "org_name": org["name"], "org_slug": org["slug"]},
                      workspace_id=None, actor_id=actor.id)
    return out


async def my_invitations(conn: AsyncConnection, actor: Actor) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select i.id, i.role, i.expires_at, o.id as org_id, o.name as org_name, o.slug as org_slug
           from core.invitations i join core.organisations o on o.id = i.org_id and o.deleted_at is null
           where lower(i.email) = lower(:e) and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
             and not exists (select 1 from core.organisation_members m where m.org_id = i.org_id and m.user_id = :u)""",
        e=actor.email, u=actor.id,
    )


async def accept_invitation(conn: AsyncConnection, actor: Actor, invitation_id: uuid.UUID) -> dict[str, Any]:
    inv = await fetch_one(
        conn,
        """select * from core.invitations where id = :i and lower(email) = lower(:e) and accepted_at is null
           and revoked_at is null and expires_at > now() for update""",
        i=invitation_id, e=actor.email,
    )
    if inv is None:
        raise NotFound("Invitation not found or expired")
    await add_org_member(conn, inv["org_id"], actor.id, inv["role"], list(inv["workspace_ids"]))
    await execute(conn, "update core.invitations set accepted_at = now() where id = :i", i=invitation_id)
    await audit(conn, action="org.invitation.accepted", entity_type="invitation", entity_id=invitation_id,
                actor_id=actor.id, org_id=inv["org_id"], ip=actor.ip)
    org = await fetch_one(conn, "select id, name, slug from core.organisations where id = :o", o=inv["org_id"])
    return {"status": "joined", "organisation": org, "role": inv["role"]}
