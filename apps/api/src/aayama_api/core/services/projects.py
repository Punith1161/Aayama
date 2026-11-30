"""Projects with exactly one owner and role-based members."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.audit import audit, notify
from aayama_api.core.auth import Actor
from aayama_api.core.db import execute, fetch_all, fetch_one, fetch_val
from aayama_api.core.errors import Conflict, NotFound, ValidationFailed
from aayama_api.core.events import publish
from aayama_api.core.registry import ModuleRegistry
from aayama_api.core.slugs import record_redirect, resolve_redirect, unique_child_slug

_PROJECT_COLS = """p.id, p.workspace_id, p.owner_id, p.name, p.slug, p.description, p.color, p.status, p.start_date,
  p.target_date, p.client_id, p.budget_minor, p.budget_currency, p.created_at, p.updated_at"""


async def _can_join_project(conn: AsyncConnection, ws_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """Project members must have workspace access, or be org guests invited directly to the project."""
    return bool(await fetch_val(
        conn,
        """select core.is_workspace_member(:w, :u)
              or exists (select 1 from core.workspaces w join core.organisation_members m
                         on m.org_id = w.org_id and m.user_id = :u and m.role = 'guest' where w.id = :w)""",
        w=ws_id, u=user_id,
    ))


async def list_projects(conn: AsyncConnection, registry: ModuleRegistry, ws_id: uuid.UUID, viewer_id: uuid.UUID,
                        status: str | None = None) -> list[dict[str, Any]]:
    rows = await fetch_all(
        conn,
        f"""select {_PROJECT_COLS}, core.project_role(p.id, :u) as my_role,
                   jsonb_build_object('id', o.id, 'display_name', o.display_name, 'avatar_url', o.avatar_url,
                                      'email', o.email) as owner,
                   (select count(*) from core.project_members x where x.project_id = p.id) as member_count,
                   (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'display_name', u.display_name,
                            'avatar_url', u.avatar_url, 'role', pm.role) order by pm.added_at), '[]'::jsonb)
                    from (select * from core.project_members where project_id = p.id order by added_at limit 4) pm
                    join core.users u on u.id = pm.user_id) as members_preview
            from core.projects p join core.users o on o.id = p.owner_id
            where p.workspace_id = :w and core.has_project_role(p.id, 'viewer', :u)
              and (cast(:s as text) is null or p.status = :s)
            order by case p.status when 'active' then 0 when 'planning' then 1 when 'on_hold' then 2
                     when 'completed' then 3 else 4 end, p.name""",
        w=ws_id, u=viewer_id, s=status,
    )
    stats: dict[uuid.UUID, dict[str, int]] = {}
    ids = [r["id"] for r in rows]
    if ids:
        for key in registry.order:
            provider = registry.modules[key].backend.project_stats
            if provider and await registry.is_enabled(conn, ws_id, key):
                for pid, s in (await provider(conn, ids)).items():
                    agg = stats.setdefault(pid, {"total": 0, "done": 0, "overdue": 0})
                    for k2 in agg:
                        agg[k2] += int(s.get(k2, 0))
    for r in rows:
        s = stats.get(r["id"], {"total": 0, "done": 0, "overdue": 0})
        r["progress"] = {**s, "percent": round(100 * s["done"] / s["total"]) if s["total"] else 0}
    return rows


async def get_project(conn: AsyncConnection, ws_id: uuid.UUID, project_id: uuid.UUID,
                      viewer_id: uuid.UUID) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        f"""select {_PROJECT_COLS}, core.project_role(p.id, :u) as my_role,
                   jsonb_build_object('id', o.id, 'display_name', o.display_name, 'avatar_url', o.avatar_url,
                                      'email', o.email) as owner
            from core.projects p join core.users o on o.id = p.owner_id
            where p.id = :p and p.workspace_id = :w""",
        p=project_id, w=ws_id, u=viewer_id,
    )
    if row is None:
        raise NotFound("Project not found")
    return row


async def resolve_slug(conn: AsyncConnection, ws_id: uuid.UUID, slug: str) -> tuple[uuid.UUID | None, bool]:
    pid = await fetch_val(conn, "select id from core.projects where workspace_id = :w and slug = :s", w=ws_id, s=slug)
    if pid:
        return pid, False
    return await resolve_redirect(conn, "project", slug, ws_id), True


async def create_project(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, data: dict[str, Any]) -> uuid.UUID:
    owner_id: uuid.UUID = data.pop("owner_id", None) or actor.id
    if not await _can_join_project(conn, ws_id, owner_id):
        raise ValidationFailed("The owner must have access to this workspace")
    slug = await unique_child_slug(conn, "core.projects", "workspace_id", ws_id, data["name"])
    cols = ["workspace_id", "owner_id", "slug", *data.keys()]
    row = await fetch_one(
        conn,
        f"insert into core.projects ({', '.join(cols)}) values ({', '.join(':' + c for c in cols)}) returning id",
        workspace_id=ws_id, owner_id=owner_id, slug=slug, **data,
    )
    assert row is not None
    pid: uuid.UUID = row["id"]
    await execute(conn, "insert into core.project_members (project_id, user_id, role) values (:p, :u, 'owner')",
                  p=pid, u=owner_id)
    if owner_id != actor.id and await fetch_val(conn, "select core.workspace_role(:w, :u) is not null "
                                                      "and core.workspace_role(:w, :u) <> 'manager'", w=ws_id, u=actor.id):
        await execute(conn, "insert into core.project_members (project_id, user_id, role) values (:p, :u, 'lead') "
                            "on conflict do nothing", p=pid, u=actor.id)
    await audit(conn, action="project.created", entity_type="project", entity_id=pid, actor_id=actor.id,
                workspace_id=ws_id, data={"name": data["name"], "owner_id": str(owner_id)}, ip=actor.ip)
    await publish(conn, "project.created", {"project_id": str(pid), "name": data["name"], "owner_id": str(owner_id),
                                             "path": f"projects/{slug}"},
                  workspace_id=ws_id, actor_id=actor.id)
    return pid


async def update_project(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, project_id: uuid.UUID,
                         changes: dict[str, Any]) -> None:
    current = await fetch_one(conn, "select * from core.projects where id = :p and workspace_id = :w",
                              p=project_id, w=ws_id)
    if current is None:
        raise NotFound("Project not found")
    if "slug" in changes and changes["slug"] != current["slug"]:
        if await fetch_val(conn, "select 1 from core.projects where workspace_id = :w and slug = :s",
                           w=ws_id, s=changes["slug"]):
            raise Conflict("Another project already uses that URL")
        await record_redirect(conn, "project", project_id, current["slug"], ws_id)
    if not changes:
        return
    sets = ", ".join(f"{k} = :{k}" for k in changes)
    await execute(conn, f"update core.projects set {sets} where id = :id", id=project_id, **changes)
    await audit(conn, action="project.updated", entity_type="project", entity_id=project_id, actor_id=actor.id,
                workspace_id=ws_id, data={k: str(v) for k, v in changes.items()}, ip=actor.ip)
    if "status" in changes and changes["status"] != current["status"]:
        await publish(conn, "project.status_changed", {"project_id": str(project_id), "from": current["status"],
                                                       "to": changes["status"], "name": current["name"],
                                                       "path": f"projects/{changes.get('slug', current['slug'])}"},
                      workspace_id=ws_id, actor_id=actor.id)


async def delete_project(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, project_id: uuid.UUID) -> None:
    name = await fetch_val(conn, "select name from core.projects where id = :p and workspace_id = :w",
                           p=project_id, w=ws_id)
    if name is None:
        raise NotFound("Project not found")
    await execute(conn, "delete from core.projects where id = :p", p=project_id)
    await audit(conn, action="project.deleted", entity_type="project", entity_id=project_id, actor_id=actor.id,
                workspace_id=ws_id, data={"name": name}, ip=actor.ip)
    await publish(conn, "project.deleted", {"project_id": str(project_id)}, workspace_id=ws_id, actor_id=actor.id)


async def list_members(conn: AsyncConnection, project_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select pm.user_id, pm.role, pm.added_at, u.email, u.display_name, u.avatar_url
           from core.project_members pm join core.users u on u.id = pm.user_id where pm.project_id = :p
           order by array_position(array['owner','lead','contributor','viewer'], pm.role), u.display_name""",
        p=project_id,
    )


async def add_member(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, project_id: uuid.UUID,
                     user_id: uuid.UUID, role: str) -> None:
    if role == "owner":
        raise ValidationFailed("Use ownership transfer to set the owner")
    if not await _can_join_project(conn, ws_id, user_id):
        raise ValidationFailed("They need access to this workspace first, or must be an organisation guest")
    existing = await fetch_val(conn, "select role from core.project_members where project_id = :p and user_id = :u",
                               p=project_id, u=user_id)
    if existing == "owner":
        raise Conflict("The owner's role cannot be changed; transfer ownership instead")
    await execute(conn, """insert into core.project_members (project_id, user_id, role) values (:p, :u, :r)
                           on conflict (project_id, user_id) do update set role = excluded.role""",
                  p=project_id, u=user_id, r=role)
    await audit(conn, action="project.member.added" if existing is None else "project.member.role_changed",
                entity_type="user", entity_id=user_id, actor_id=actor.id, workspace_id=ws_id,
                data={"project_id": str(project_id), "role": role, "previous": existing}, ip=actor.ip)
    if existing is None:
        proj = await fetch_one(conn, """select p.name, p.slug, w.slug as ws_slug from core.projects p
                                        join core.workspaces w on w.id = p.workspace_id where p.id = :p""",
                               p=project_id)
        assert proj is not None
        await notify(conn, user_id=user_id, workspace_id=ws_id, type="project.member_added",
                     title=f"You were added to {proj['name']}", body=f"Role: {role}",
                     link=f"/w/{proj['ws_slug']}/projects/{proj['slug']}", actor_id=actor.id)
        await publish(conn, "project.member_added", {"project_id": str(project_id), "user_id": str(user_id),
                                                     "role": role}, workspace_id=ws_id, actor_id=actor.id)


async def remove_member(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, project_id: uuid.UUID,
                        user_id: uuid.UUID) -> None:
    role = await fetch_val(conn, "select role from core.project_members where project_id = :p and user_id = :u",
                           p=project_id, u=user_id)
    if role is None:
        raise NotFound("Member not found")
    if role == "owner":
        raise Conflict("Transfer ownership before removing the owner")
    await execute(conn, "delete from core.project_members where project_id = :p and user_id = :u", p=project_id, u=user_id)
    await audit(conn, action="project.member.removed", entity_type="user", entity_id=user_id, actor_id=actor.id,
                workspace_id=ws_id, data={"project_id": str(project_id), "role": role}, ip=actor.ip)


async def transfer_owner(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, project_id: uuid.UUID,
                         new_owner_id: uuid.UUID, previous_owner_role: str = "lead") -> None:
    current = await fetch_val(conn, "select owner_id from core.projects where id = :p and workspace_id = :w",
                              p=project_id, w=ws_id)
    if current is None:
        raise NotFound("Project not found")
    if current == new_owner_id:
        return
    if not await _can_join_project(conn, ws_id, new_owner_id):
        raise ValidationFailed("The new owner must have access to this workspace")
    await execute(conn, "update core.project_members set role = :r where project_id = :p and user_id = :u",
                  r=previous_owner_role, p=project_id, u=current)
    await execute(conn, """insert into core.project_members (project_id, user_id, role) values (:p, :u, 'owner')
                           on conflict (project_id, user_id) do update set role = 'owner'""", p=project_id, u=new_owner_id)
    await execute(conn, "update core.projects set owner_id = :u where id = :p", u=new_owner_id, p=project_id)
    await audit(conn, action="project.ownership_transferred", entity_type="project", entity_id=project_id,
                actor_id=actor.id, workspace_id=ws_id, data={"from": str(current), "to": str(new_owner_id)}, ip=actor.ip)
    await notify(conn, user_id=new_owner_id, workspace_id=ws_id, type="project.ownership",
                 title="You are now a project owner")
    await publish(conn, "project.owner_changed", {"project_id": str(project_id), "from": str(current),
                                                  "to": str(new_owner_id)}, workspace_id=ws_id, actor_id=actor.id)
