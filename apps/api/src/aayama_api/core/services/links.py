"""Generic typed links between any two entities, plus cross-module search (§9.1).

Core never knows entity tables: it asks the module that declared `linkable:<type>` to resolve
ids into EntitySummary objects the viewer may see. Projects are a core linkable type.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.audit import audit
from aayama_api.core.auth import Actor
from aayama_api.core.db import execute, fetch_all, fetch_one
from aayama_api.core.errors import NotFound, ValidationFailed
from aayama_api.core.events import publish
from aayama_api.core.module_api import EntitySummary
from aayama_api.core.registry import ModuleRegistry

RELATIONS = ("relates_to", "blocks", "derived_from", "attached_to", "scheduled_for")


async def _resolve_projects(conn: AsyncConnection, ws_id: uuid.UUID, ids: list[uuid.UUID],
                            viewer: uuid.UUID) -> list[EntitySummary]:
    rows = await fetch_all(
        conn,
        """select id, name, slug, status from core.projects
           where workspace_id = :w and id = any(:ids) and core.has_project_role(id, 'viewer', :v)""",
        w=ws_id, ids=ids, v=viewer,
    )
    return [EntitySummary(type="project", id=r["id"], workspace_id=ws_id, project_id=r["id"], title=r["name"],
                          path=f"projects/{r['slug']}", icon="folder-kanban", status=r["status"]) for r in rows]


async def linkable_types(conn: AsyncConnection, registry: ModuleRegistry, ws_id: uuid.UUID) -> list[dict[str, str]]:
    out = ([{"type": "project", "module": "projects", "label": "Project"}]
           if await registry.is_enabled(conn, ws_id, "projects") else [])
    for key in registry.order:
        lm = registry.modules[key]
        if lm.backend.linkables and await registry.is_enabled(conn, ws_id, key):
            out += [{"type": t, "module": key, "label": t.replace("_", " ").title()} for t in lm.backend.linkables]
    return out


async def resolve(conn: AsyncConnection, registry: ModuleRegistry, ws_id: uuid.UUID, viewer: uuid.UUID,
                  refs: list[tuple[str, uuid.UUID]]) -> dict[tuple[str, uuid.UUID], EntitySummary]:
    by_type: dict[str, list[uuid.UUID]] = defaultdict(list)
    for t, i in refs:
        by_type[t].append(i)
    out: dict[tuple[str, uuid.UUID], EntitySummary] = {}
    for t, ids in by_type.items():
        if t == "project":
            if not await registry.is_enabled(conn, ws_id, "projects"):
                continue
            summaries = await _resolve_projects(conn, ws_id, ids, viewer)
        else:
            lm = registry.linkable_owner(t)
            if lm is None or not await registry.is_enabled(conn, ws_id, lm.manifest.key):
                continue  # module disabled → linked items are hidden, links are kept
            summaries = await lm.backend.linkables[t](conn, ws_id, ids, viewer)
        for s in summaries:
            out[(s.type, s.id)] = s
    return out


async def list_links(conn: AsyncConnection, registry: ModuleRegistry, ws_id: uuid.UUID, viewer: uuid.UUID,
                     entity_type: str, entity_id: uuid.UUID) -> list[dict[str, Any]]:
    rows = await fetch_all(
        conn,
        """select * from core.links where workspace_id = :w and
             ((source_type = :t and source_id = :i) or (target_type = :t and target_id = :i))
           order by created_at desc""",
        w=ws_id, t=entity_type, i=entity_id,
    )
    others = [((r["target_type"], r["target_id"]) if (r["source_type"], r["source_id"]) == (entity_type, entity_id)
               else (r["source_type"], r["source_id"])) for r in rows]
    resolved = await resolve(conn, registry, ws_id, viewer, others)
    out = []
    for r, other in zip(rows, others, strict=True):
        summary = resolved.get(other)
        if summary is None:
            continue
        outgoing = (r["source_type"], r["source_id"]) == (entity_type, entity_id)
        out.append({"id": r["id"], "relation": r["relation"], "direction": "outgoing" if outgoing else "incoming",
                    "entity": summary.model_dump(mode="json"), "created_at": r["created_at"],
                    "created_by": r["created_by"]})
    return out


async def create_link(conn: AsyncConnection, registry: ModuleRegistry, actor: Actor, ws_id: uuid.UUID,
                      source: tuple[str, uuid.UUID], target: tuple[str, uuid.UUID], relation: str) -> dict[str, Any]:
    if relation not in RELATIONS:
        raise ValidationFailed(f"relation must be one of {RELATIONS}")
    if source == target:
        raise ValidationFailed("An item cannot link to itself")
    resolved = await resolve(conn, registry, ws_id, actor.id, [source, target])
    for ref in (source, target):
        if ref not in resolved:
            raise NotFound(f"{ref[0]} {ref[1]} not found")
    row = await fetch_one(
        conn,
        """insert into core.links (workspace_id, source_type, source_id, target_type, target_id, relation, created_by)
           values (:w, :st, :si, :tt, :ti, :r, :u)
           on conflict (workspace_id, source_type, source_id, target_type, target_id, relation)
           do update set relation = excluded.relation returning *""",
        w=ws_id, st=source[0], si=source[1], tt=target[0], ti=target[1], r=relation, u=actor.id,
    )
    assert row is not None
    await publish(conn, "link.created", {"link_id": str(row["id"]), "source_type": source[0],
                                         "source_id": str(source[1]), "target_type": target[0],
                                         "target_id": str(target[1]), "relation": relation},
                  workspace_id=ws_id, actor_id=actor.id)
    return row


async def delete_link(conn: AsyncConnection, actor: Actor, ws_id: uuid.UUID, link_id: uuid.UUID) -> None:
    n = await execute(conn, "delete from core.links where id = :l and workspace_id = :w", l=link_id, w=ws_id)
    if not n:
        raise NotFound("Link not found")
    await audit(conn, action="link.deleted", entity_type="link", entity_id=link_id, actor_id=actor.id,
                workspace_id=ws_id, ip=actor.ip)


async def search(conn: AsyncConnection, registry: ModuleRegistry, viewer: uuid.UUID, q: str,
                 ws_ids: list[uuid.UUID], types: list[str] | None = None, limit: int = 20) -> list[dict[str, Any]]:
    q = q.strip()
    if not q or not ws_ids:
        return []
    results: list[EntitySummary] = []
    if not types or "project" in types:
        rows = await fetch_all(
            conn,
            """select id, workspace_id, name, slug, status from core.projects
               where workspace_id = any(:ws) and name ilike :q and core.has_project_role(id, 'viewer', :v)
                 and exists (select 1 from core.workspace_modules m where m.workspace_id = core.projects.workspace_id
                             and m.module_key = 'projects' and m.enabled)
               order by name limit :n""",
            ws=ws_ids, q=f"%{q}%", v=viewer, n=limit,
        )
        results += [EntitySummary(type="project", id=r["id"], workspace_id=r["workspace_id"], project_id=r["id"],
                                  title=r["name"], path=f"projects/{r['slug']}", icon="folder-kanban",
                                  status=r["status"]) for r in rows]
    enabled = await fetch_all(conn, "select workspace_id, module_key from core.workspace_modules "
                                    "where workspace_id = any(:ws) and enabled", ws=ws_ids)
    per_module: dict[str, list[uuid.UUID]] = defaultdict(list)
    for r in enabled:
        per_module[r["module_key"]].append(r["workspace_id"])
    for key, wss in per_module.items():
        lm = registry.modules.get(key)
        if lm is None or lm.backend.search is None:
            continue
        if types and not set(types) & set(lm.manifest.linkable_types):
            continue
        found = await lm.backend.search(conn, wss, q, viewer, limit)
        results += [s for s in found if not types or s.type in types]
    slugs = {r["id"]: r["slug"] for r in await fetch_all(
        conn, "select id, slug, name from core.workspaces where id = any(:ws)", ws=ws_ids)}
    ql = q.lower()
    results.sort(key=lambda s: (not s.title.lower().startswith(ql), ql not in s.title.lower(), s.title.lower()))
    return [{**s.model_dump(mode="json"), "workspace_slug": slugs.get(s.workspace_id)} for s in results[:limit]]
