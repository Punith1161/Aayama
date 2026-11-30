"""Workspaces, workspace membership, and per-workspace module lifecycle (§4, §8.2)."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.audit import audit
from aayama_api.core.auth import Actor
from aayama_api.core.db import as_json, execute, fetch_all, fetch_one, fetch_val
from aayama_api.core.errors import Conflict, Forbidden, NotFound, ValidationFailed
from aayama_api.core.events import publish
from aayama_api.core.registry import ModuleRegistry
from aayama_api.core.slugs import is_valid_slug, record_redirect, resolve_redirect, unique_global_slug

TEMPLATES = ("personal", "office", "freelance", "other")
TEMPLATE_DEFAULT_NAMES = {"personal": "Home Admin", "office": "Office", "freelance": "Freelance", "other": "My Workspace"}


# --------------------------------------------------------------------------- reads
async def list_my_workspaces(conn: AsyncConnection, user_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select w.id, w.name, w.slug, w.type, w.org_id, o.slug as org_slug, o.name as org_name, w.color, w.icon,
                  w.description, w.archived_at, w.template,
                  coalesce(core.workspace_role(w.id, :u), 'guest') as role,
                  coalesce((select array_agg(module_key order by module_key) from core.workspace_modules m
                            where m.workspace_id = w.id and m.enabled), '{}') as modules
           from core.workspaces w left join core.organisations o on o.id = w.org_id
           where w.deleted_at is null
             and (core.workspace_role(w.id, :u) is not null
                  or exists (select 1 from core.projects p where p.workspace_id = w.id
                             and core.has_project_role(p.id, 'viewer', :u)))
           order by w.type desc, w.name""",
        u=user_id,
    )


async def get_workspace(conn: AsyncConnection, ws_id: uuid.UUID, user_id: uuid.UUID) -> dict[str, Any]:
    rows = [w for w in await list_my_workspaces(conn, user_id) if w["id"] == ws_id]
    if not rows:
        raise NotFound("Workspace not found")
    full = await fetch_one(conn, "select timezone, currency, slug_changed, owner_id, created_at from core.workspaces "
                                 "where id = :w", w=ws_id)
    assert full is not None
    return {**rows[0], **full}


async def resolve_slug(conn: AsyncConnection, slug: str) -> tuple[uuid.UUID | None, bool]:
    wid = await fetch_val(conn, "select id from core.workspaces where slug = :s and deleted_at is null", s=slug)
    if wid:
        return wid, False
    return await resolve_redirect(conn, "workspace", slug), True


# --------------------------------------------------------------------------- create / update
async def create_workspace(conn: AsyncConnection, registry: ModuleRegistry, actor: Actor, *, name: str,
                           org_id: uuid.UUID | None, template: str | None, modules: list[str] | None,
                           color: str | None = None, icon: str | None = None, description: str = "",
                           timezone: str | None = None, currency: str | None = None,
                           slug: str | None = None) -> dict[str, Any]:
    ws_type = "organisation" if org_id else "personal"
    if template and template not in TEMPLATES:
        raise ValidationFailed(f"template must be one of {TEMPLATES}")
    if org_id is None:
        dup = await fetch_val(conn, "select 1 from core.workspaces where owner_id = :u and org_id is null and "
                                    "lower(name) = lower(:n) and deleted_at is null", u=actor.id, n=name)
    else:
        dup = await fetch_val(conn, "select 1 from core.workspaces where org_id = :o and lower(name) = lower(:n) "
                                    "and deleted_at is null", o=org_id, n=name)
    if dup:
        raise Conflict("You already have a workspace with that name")
    if slug:
        if not is_valid_slug(slug) or await _slug_taken(conn, slug):
            raise Conflict("That URL is taken or not allowed")
    else:
        slug = await unique_global_slug(conn, "core.workspaces", name)
    ws = await fetch_one(
        conn,
        """insert into core.workspaces (type, org_id, owner_id, name, slug, template, color, icon, description,
             timezone, currency)
           values (:t, :o, :u, :n, :s, :tpl, coalesce(:c, '#6366f1'), coalesce(:i, 'briefcase'), :d, :tz, :cur)
           returning *""",
        t=ws_type, o=org_id, u=actor.id, n=name.strip(), s=slug, tpl=template, c=color, i=icon, d=description,
        tz=timezone, cur=currency,
    )
    assert ws is not None
    await execute(conn, "insert into core.workspace_members (workspace_id, user_id, role) values (:w, :u, 'manager')",
                  w=ws["id"], u=actor.id)
    wanted = list(modules) if modules is not None else recommended_modules(registry, template or "other", ws_type)
    wanted += [m.key for m in registry.manifests() if m.system]
    for key in dict.fromkeys(wanted):
        lm = registry.modules.get(key)
        if lm and lm.manifest.allowed_in(ws_type):
            await enable_module(conn, registry, actor, ws["id"], key, quiet=True)
    await audit(conn, action="workspace.created", entity_type="workspace", entity_id=ws["id"], actor_id=actor.id,
                workspace_id=ws["id"], org_id=org_id, data={"name": name, "template": template}, ip=actor.ip)
    await publish(conn, "workspace.created", {"workspace_id": str(ws["id"]), "name": name},
                  workspace_id=ws["id"], actor_id=actor.id)
    return await get_workspace(conn, ws["id"], actor.id)


async def _slug_taken(conn: AsyncConnection, slug: str, own_id: uuid.UUID | None = None) -> bool:
    """A slug is taken if a live workspace uses it or another workspace's old URL redirects from it."""
    return bool(await fetch_val(
        conn,
        """select exists (select 1 from core.workspaces where slug = :s)
              or exists (select 1 from core.slug_redirects where entity_type = 'workspace' and old_slug = :s
                         and parent_id is null and entity_id is distinct from cast(:own as uuid))""",
        s=slug, own=own_id,
    ))


def recommended_modules(registry: ModuleRegistry, template: str, ws_type: str) -> list[str]:
    return [m.key for m in registry.manifests()
            if template in m.recommended_for and m.allowed_in(ws_type) and not m.system]


async def update_workspace(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, changes: dict[str, Any]) -> None:
    ws = await fetch_one(conn, "select * from core.workspaces where id = :w", w=ws_id)
    assert ws is not None
    if "name" in changes:
        if ws["org_id"]:
            dup = await fetch_val(conn, "select 1 from core.workspaces where org_id = :o and lower(name) = lower(:n) "
                                        "and id <> :w and deleted_at is null", o=ws["org_id"], n=changes["name"], w=ws_id)
        else:
            dup = await fetch_val(conn, "select 1 from core.workspaces where owner_id = :u and org_id is null and "
                                        "lower(name) = lower(:n) and id <> :w and deleted_at is null",
                                  u=ws["owner_id"], n=changes["name"], w=ws_id)
        if dup:
            raise Conflict("A workspace with that name already exists")
    if "slug" in changes and changes["slug"] != ws["slug"]:
        if ws["slug_changed"]:
            raise Conflict("The workspace URL can only be changed once")
        if not is_valid_slug(changes["slug"]) or await _slug_taken(conn, changes["slug"], ws_id):
            raise Conflict("That URL is taken or not allowed")
        await record_redirect(conn, "workspace", ws_id, ws["slug"])
        changes["slug_changed"] = True
    elif "slug" in changes:
        changes.pop("slug")
    if changes:
        sets = ", ".join(f"{k} = :{k}" for k in changes)
        await execute(conn, f"update core.workspaces set {sets} where id = :id", id=ws_id, **changes)
        await audit(conn, action="workspace.updated", entity_type="workspace", entity_id=ws_id, actor_id=actor.id,
                    workspace_id=ws_id, org_id=ws["org_id"], data={k: str(v) for k, v in changes.items()}, ip=actor.ip)


async def set_archived(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, archived: bool) -> None:
    await execute(conn, f"update core.workspaces set archived_at = {'now()' if archived else 'null'} where id = :w",
                  w=ws_id)
    await audit(conn, action="workspace.archived" if archived else "workspace.unarchived", entity_type="workspace",
                entity_id=ws_id, actor_id=actor.id, workspace_id=ws_id, ip=actor.ip)


async def soft_delete(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, confirm_name: str) -> None:
    ws = await fetch_one(conn, "select name, org_id from core.workspaces where id = :w", w=ws_id)
    assert ws is not None
    if confirm_name.strip() != ws["name"]:
        raise ValidationFailed("Type the workspace name exactly to confirm deletion")
    await execute(conn, "update core.workspaces set deleted_at = now() where id = :w", w=ws_id)
    await audit(conn, action="workspace.deleted", entity_type="workspace", entity_id=ws_id, actor_id=actor.id,
                workspace_id=ws_id, org_id=ws["org_id"], data={"recovery_until_days": 30}, ip=actor.ip)


async def list_deleted(conn: AsyncConnection, user_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select id, name, slug, deleted_at, deleted_at + interval '30 days' as purge_after from core.workspaces w
           where deleted_at is not null and deleted_at > now() - interval '30 days'
             and (owner_id = :u or (org_id is not null and core.org_role(org_id, :u) in ('owner','admin')))""",
        u=user_id,
    )


async def restore(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID) -> None:
    n = await execute(
        conn,
        """update core.workspaces set deleted_at = null where id = :w and deleted_at > now() - interval '30 days'
           and (owner_id = :u or (org_id is not null and core.org_role(org_id, :u) in ('owner','admin')))""",
        w=ws_id, u=actor.id,
    )
    if not n:
        raise NotFound("Workspace not found or past its recovery window")
    await audit(conn, action="workspace.restored", entity_type="workspace", entity_id=ws_id, actor_id=actor.id,
                workspace_id=ws_id, ip=actor.ip)


# --------------------------------------------------------------------------- members
async def list_members(conn: AsyncConnection, ws_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select u.id as user_id, u.email, u.display_name, u.avatar_url, core.workspace_role(:w, u.id) as role,
                  coalesce(wm.role_overridden, false) as role_overridden, wm.user_id is null as implicit
           from core.users u
           left join core.workspace_members wm on wm.workspace_id = :w and wm.user_id = u.id
           where core.workspace_role(:w, u.id) is not null
             and (wm.user_id is not null or u.id in (select m.user_id from core.organisation_members m
                   join core.workspaces w on w.org_id = m.org_id where w.id = :w))
           order by u.display_name""",
        w=ws_id,
    )


async def add_member(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, user_id: uuid.UUID,
                     role: str | None) -> None:
    ws = await fetch_one(conn, "select type, org_id from core.workspaces where id = :w", w=ws_id)
    assert ws is not None
    if ws["type"] == "personal":
        raise Forbidden("Personal workspaces are private and cannot have members")
    org_role = await fetch_val(conn, "select role from core.organisation_members where org_id = :o and user_id = :u",
                               o=ws["org_id"], u=user_id)
    if org_role is None:
        raise ValidationFailed("Only organisation members can be added to this workspace")
    if org_role == "guest":
        raise ValidationFailed("Guests get access to projects, not whole workspaces. Add them to a project instead.")
    derived = {"owner": "manager", "admin": "manager", "member": "editor"}[org_role]
    final = role or derived
    await execute(
        conn,
        """insert into core.workspace_members (workspace_id, user_id, role, role_overridden) values (:w, :u, :r, :o)
           on conflict (workspace_id, user_id) do update set role = excluded.role, role_overridden = excluded.role_overridden""",
        w=ws_id, u=user_id, r=final, o=final != derived,
    )
    await audit(conn, action="workspace.member.added", entity_type="user", entity_id=user_id, actor_id=actor.id,
                workspace_id=ws_id, org_id=ws["org_id"], data={"role": final}, ip=actor.ip)


async def remove_member(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, user_id: uuid.UUID) -> None:
    owned = await fetch_all(conn, "select name from core.projects where workspace_id = :w and owner_id = :u",
                            w=ws_id, u=user_id)
    if owned:
        raise Conflict("Transfer ownership of their projects first", projects=[p["name"] for p in owned])
    ws_owner = await fetch_val(conn, "select owner_id from core.workspaces where id = :w", w=ws_id)
    if ws_owner == user_id:
        raise Conflict("The workspace creator cannot be removed")
    await execute(conn, """delete from core.project_members pm using core.projects p
                           where pm.project_id = p.id and p.workspace_id = :w and pm.user_id = :u""", w=ws_id, u=user_id)
    await execute(conn, "delete from core.workspace_members where workspace_id = :w and user_id = :u", w=ws_id, u=user_id)
    await audit(conn, action="workspace.member.removed", entity_type="user", entity_id=user_id, actor_id=actor.id,
                workspace_id=ws_id, ip=actor.ip)


# --------------------------------------------------------------------------- modules
async def workspace_modules(conn: AsyncConnection, registry: ModuleRegistry, ws_id: uuid.UUID) -> list[dict[str, Any]]:
    ws_type = await fetch_val(conn, "select type from core.workspaces where id = :w", w=ws_id)
    rows = {r["module_key"]: r for r in await fetch_all(
        conn, "select * from core.workspace_modules where workspace_id = :w", w=ws_id)}
    out = []
    for m in registry.manifests():
        if not m.allowed_in(ws_type):
            continue
        r = rows.get(m.key)
        status = "enabled" if r and r["enabled"] else "disabled"
        out.append({
            "key": m.key, "name": m.name, "category": m.category, "description": m.description, "icon": m.icon,
            "version": m.version, "system": m.system, "requires": m.requires, "status": status,
            "installed": r is not None, "installed_version": r["installed_version"] if r else None,
            "settings": r["settings"] if r else {}, "dependents": registry.dependents_of(m.key),
            "update_available": bool(r and r["installed_version"] != m.version),
        })
    return out


async def enable_module(conn: AsyncConnection, registry: ModuleRegistry, actor: Actor, ws_id: uuid.UUID, key: str,
                        *, quiet: bool = False) -> list[str]:
    """Enable `key` and (first) everything it requires. Returns the keys that changed."""
    lm = registry.get(key)
    ws_type = await fetch_val(conn, "select type from core.workspaces where id = :w", w=ws_id)
    if not lm.manifest.allowed_in(ws_type):
        raise ValidationFailed(f"{lm.manifest.name} is not available in {ws_type} workspaces")
    changed: list[str] = []
    for k in [*reversed(registry.requirements_of(key)), key]:
        mod = registry.get(k)
        row = await fetch_one(conn, "select enabled from core.workspace_modules where workspace_id = :w "
                                    "and module_key = :k for update", w=ws_id, k=k)
        if row and row["enabled"]:
            continue
        if row is None:
            await execute(conn, "insert into core.workspace_modules (workspace_id, module_key, enabled, installed_version) "
                                "values (:w, :k, true, :v)", w=ws_id, k=k, v=mod.manifest.version)
            if mod.backend.on_install:
                await mod.backend.on_install(conn, ws_id, actor.id)
            action = "module.installed"
        else:
            await execute(conn, "update core.workspace_modules set enabled = true where workspace_id = :w "
                                "and module_key = :k", w=ws_id, k=k)
            action = "module.enabled"
        changed.append(k)
        await audit(conn, action=action, entity_type="module", entity_id=None, actor_id=actor.id, workspace_id=ws_id,
                    data={"module": k, "auto": k != key}, ip=actor.ip)
        if not quiet:
            await publish(conn, "workspace.module_enabled", {"module": k}, workspace_id=ws_id, actor_id=actor.id)
    return changed


async def disable_module(conn: AsyncConnection, registry: ModuleRegistry, actor: Actor, ws_id: uuid.UUID,
                         key: str) -> list[str]:
    """Soft disable `key` and every enabled module that requires it. Data is kept."""
    lm = registry.get(key)
    if lm.manifest.system:
        raise ValidationFailed("System modules cannot be disabled")
    changed = []
    for k in [*registry.dependents_of(key), key]:
        n = await execute(conn, "update core.workspace_modules set enabled = false where workspace_id = :w "
                                "and module_key = :k and enabled", w=ws_id, k=k)
        if n:
            changed.append(k)
            await audit(conn, action="module.disabled", entity_type="module", entity_id=None, actor_id=actor.id,
                        workspace_id=ws_id, data={"module": k, "cascade_from": key if k != key else None}, ip=actor.ip)
            await publish(conn, "workspace.module_disabled", {"module": k}, workspace_id=ws_id, actor_id=actor.id)
    return changed


async def purge_module(conn: AsyncConnection, registry: ModuleRegistry, actor: Actor, ws_id: uuid.UUID, key: str,
                       confirm: str) -> None:
    lm = registry.get(key)
    if confirm != key:
        raise ValidationFailed(f"Type {key!r} to confirm purging this module's data")
    row = await fetch_one(conn, "select enabled from core.workspace_modules where workspace_id = :w and module_key = :k",
                          w=ws_id, k=key)
    if row is None:
        raise NotFound("Module has no data in this workspace")
    if row["enabled"]:
        raise Conflict("Disable the module before purging its data")
    for dep in registry.dependents_of(key):
        if await fetch_val(conn, "select 1 from core.workspace_modules where workspace_id = :w and module_key = :k",
                           w=ws_id, k=dep):
            raise Conflict(f"Purge {dep} first; it depends on {key}")
    if lm.backend.on_purge:
        await lm.backend.on_purge(conn, ws_id, actor.id)
    await execute(conn, "delete from core.workspace_modules where workspace_id = :w and module_key = :k", w=ws_id, k=key)
    await audit(conn, action="module.purged", entity_type="module", entity_id=None, actor_id=actor.id,
                workspace_id=ws_id, data={"module": key}, ip=actor.ip)


async def update_module_settings(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, key: str,
                                 settings: dict[str, Any]) -> None:
    n = await execute(conn, "update core.workspace_modules set settings = cast(:s as jsonb) where workspace_id = :w "
                            "and module_key = :k", s=as_json(settings), w=ws_id, k=key)
    if not n:
        raise NotFound("Module not installed")
    await audit(conn, action="module.settings_changed", entity_type="module", entity_id=None, actor_id=actor.id,
                workspace_id=ws_id, data={"module": key}, ip=actor.ip)


async def request_module_change(conn: AsyncConnection, registry: ModuleRegistry, actor: Actor, ws_id: uuid.UUID,
                                key: str, enable: bool) -> dict[str, Any]:
    registry.get(key)
    row = await fetch_one(
        conn,
        """insert into core.module_change_requests (workspace_id, module_key, enable, requested_by)
           values (:w, :k, :e, :u) returning *""",
        w=ws_id, k=key, e=enable, u=actor.id,
    )
    assert row is not None
    from aayama_api.core.audit import notify
    managers = await fetch_all(
        conn,
        """select u.id as user_id from core.users u
           where core.workspace_role(:w, u.id) = 'manager'
             and (u.id in (select user_id from core.workspace_members where workspace_id = :w)
                  or u.id in (select m.user_id from core.organisation_members m
                              join core.workspaces w on w.org_id = m.org_id where w.id = :w))""",
        w=ws_id,
    )
    for m in managers:
        await notify(conn, user_id=m["user_id"], workspace_id=ws_id, type="module.change_requested",
                     title=f"Module change requested: {'enable' if enable else 'disable'} {key}", body=actor.email)
    return row


async def list_module_requests(conn: AsyncConnection, ws_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select r.*, u.email, u.display_name from core.module_change_requests r
           join core.users u on u.id = r.requested_by
           where r.workspace_id = :w and r.status = 'pending' order by r.created_at""",
        w=ws_id,
    )


async def decide_module_request(conn: AsyncConnection, registry: ModuleRegistry, actor: Actor, ws_id: uuid.UUID,
                                request_id: uuid.UUID, approve: bool) -> None:
    req = await fetch_one(conn, "select * from core.module_change_requests where id = :r and workspace_id = :w "
                                "and status = 'pending' for update", r=request_id, w=ws_id)
    if req is None:
        raise NotFound("Request not found")
    if approve:
        if req["enable"]:
            await enable_module(conn, registry, actor, ws_id, req["module_key"])
        else:
            await disable_module(conn, registry, actor, ws_id, req["module_key"])
    await execute(conn, "update core.module_change_requests set status = :s, decided_by = :u, decided_at = now() "
                        "where id = :r", s="approved" if approve else "rejected", u=actor.id, r=request_id)
