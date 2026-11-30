"""Per-user dashboard layouts, presets and navigation preferences (§7).

Layout JSON is versioned. CURRENT_SCHEMA_VERSION = 2:
    {"items":   [{"i": widget_id, "x", "y", "w", "h"}],   # desktop, 12 columns
     "md":      [{"i", "x", "y", "w", "h"}] | null,        # tablet, 8 columns (derived if null)
     "sm_order":[widget_id, ...],                           # phone: stacked order
     "hidden":  [widget_id, ...]}
Version 1 (pre-release) stored {"widgets": [{"id", "x", "y", "w", "h", "visible"}]}.
Older versions are migrated on read by `migrate_layout`.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.db import as_json, execute, fetch_all, fetch_one
from aayama_api.core.errors import Conflict, NotFound, PreconditionFailed
from aayama_api.core.manifest import WidgetSpec
from aayama_api.core.registry import ModuleRegistry

CURRENT_SCHEMA_VERSION = 2
DESKTOP_COLS, TABLET_COLS = 12, 8
BUILTIN_PRESETS = ("overview", "focus", "money-heavy", "blank")


# --------------------------------------------------------------------------- migrations
def _v1_to_v2(layout: dict[str, Any]) -> dict[str, Any]:
    widgets = layout.get("widgets", [])
    items = [{"i": w["id"], "x": w.get("x", 0), "y": w.get("y", 0), "w": w.get("w", 4), "h": w.get("h", 4)}
             for w in widgets if w.get("visible", True)]
    return {
        "items": items, "md": None,
        "sm_order": [i["i"] for i in sorted(items, key=lambda it: (it["y"], it["x"]))],
        "hidden": [w["id"] for w in widgets if not w.get("visible", True)],
    }


MIGRATIONS: dict[int, Callable[[dict[str, Any]], dict[str, Any]]] = {1: _v1_to_v2}


def migrate_layout(schema_version: int, layout: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    v = schema_version
    while v < CURRENT_SCHEMA_VERSION:
        layout = MIGRATIONS[v](layout)
        v += 1
    return v, layout


# --------------------------------------------------------------------------- generation
async def available_widgets(conn: AsyncConnection, registry: ModuleRegistry,
                            ws_id: uuid.UUID) -> list[tuple[str, WidgetSpec]]:
    enabled = {r["module_key"] for r in await fetch_all(
        conn, "select module_key from core.workspace_modules where workspace_id = :w and enabled", w=ws_id)}
    return [(m.category, w) for m in registry.manifests() if m.key in enabled for w in m.widgets]


def pack(specs: list[tuple[str, int, int]], cols: int) -> list[dict[str, Any]]:
    """Simple shelf packing: left to right, wrap to a new row."""
    items, x, y, row_h = [], 0, 0, 0
    for wid, w, h in specs:
        w = min(w, cols)
        if x + w > cols:
            x, y, row_h = 0, y + row_h, 0
        items.append({"i": wid, "x": x, "y": y, "w": w, "h": h})
        x += w
        row_h = max(row_h, h)
    return items


def build_preset(name: str, widgets: list[tuple[str, WidgetSpec]]) -> dict[str, Any]:
    if name == "blank":
        chosen: list[tuple[str, int, int]] = []
    elif name == "focus":
        work = [w for c, w in widgets if c in ("work", "collaboration")][:3]
        chosen = [(w.id, max(w.min_size[0], min(6, w.max_size[0])), max(w.default_size[1], 5)) for w in work]
    elif name == "money-heavy":
        ordered = sorted(widgets, key=lambda cw: 0 if cw[0] == "money" else 1)
        chosen = [(w.id, w.default_size[0], w.default_size[1]) for _, w in ordered]
    else:  # overview
        chosen = [(w.id, w.default_size[0], w.default_size[1]) for _, w in widgets]
    items = pack(chosen, DESKTOP_COLS)
    shown = {c[0] for c in chosen}
    return {"items": items, "md": None, "sm_order": [i["i"] for i in items],
            "hidden": [w.id for _, w in widgets if w.id not in shown]}


def normalise(layout: dict[str, Any], widgets: list[tuple[str, WidgetSpec]]) -> dict[str, Any]:
    """Clamp sizes to widget min/max; keep unknown ids (module may be re-enabled later)."""
    specs = {w.id: w for _, w in widgets}

    def clamp(items: list[dict[str, Any]] | None, cols: int) -> list[dict[str, Any]] | None:
        if items is None:
            return None
        out, seen = [], set()
        for it in items:
            if it["i"] in seen:
                continue
            seen.add(it["i"])
            s = specs.get(it["i"])
            w, h = int(it["w"]), int(it["h"])
            if s:
                w = max(s.min_size[0], min(w, s.max_size[0]))
                h = max(s.min_size[1], min(h, s.max_size[1]))
            w = min(w, cols)
            out.append({"i": it["i"], "x": max(0, min(int(it["x"]), cols - w)), "y": max(0, int(it["y"])), "w": w, "h": h})
        return out

    return {
        "items": clamp(layout.get("items", []), DESKTOP_COLS) or [],
        "md": clamp(layout.get("md"), TABLET_COLS),
        "sm_order": list(dict.fromkeys(layout.get("sm_order", []))),
        "hidden": list(dict.fromkeys(layout.get("hidden", []))),
    }


# --------------------------------------------------------------------------- CRUD
async def get_layout(conn: AsyncConnection, registry: ModuleRegistry, user_id: uuid.UUID,
                     ws_id: uuid.UUID) -> dict[str, Any]:
    widgets = await available_widgets(conn, registry, ws_id)
    row = await fetch_one(conn, "select * from core.dashboard_layouts where user_id = :u and workspace_id = :w",
                          u=user_id, w=ws_id)
    if row is None:
        template = await fetch_one(conn, "select template from core.workspaces where id = :w", w=ws_id)
        preset = "money-heavy" if template and template["template"] == "freelance" else "overview"
        return {"schema_version": CURRENT_SCHEMA_VERSION, "revision": 0, "layout": build_preset(preset, widgets),
                "is_default": True, "migrated_from": None}
    version, layout = migrate_layout(row["schema_version"], row["layout"])
    # Widgets from newly enabled modules appear in the drawer as hidden, never silently placed.
    placed = {i["i"] for i in layout["items"]} | set(layout["hidden"])
    layout["hidden"] += [w.id for _, w in widgets if w.id not in placed]
    return {"schema_version": version, "revision": row["revision"], "layout": layout, "is_default": False,
            "migrated_from": row["schema_version"] if row["schema_version"] != version else None}


async def put_layout(conn: AsyncConnection, registry: ModuleRegistry, user_id: uuid.UUID, ws_id: uuid.UUID,
                     layout: dict[str, Any], expected_revision: int | None) -> dict[str, Any]:
    widgets = await available_widgets(conn, registry, ws_id)
    clean = normalise(layout, widgets)
    row = await fetch_one(conn, "select revision from core.dashboard_layouts where user_id = :u and workspace_id = :w "
                                "for update", u=user_id, w=ws_id)
    current = row["revision"] if row else 0
    if expected_revision is not None and expected_revision != current:
        raise PreconditionFailed("Your dashboard was changed in another tab. Reload to see the latest layout.")
    new = await fetch_one(
        conn,
        """insert into core.dashboard_layouts (user_id, workspace_id, schema_version, layout, revision)
           values (:u, :w, :v, cast(:l as jsonb), 1)
           on conflict (user_id, workspace_id) do update set layout = excluded.layout,
             schema_version = excluded.schema_version, revision = core.dashboard_layouts.revision + 1,
             updated_at = now()
           returning revision""",
        u=user_id, w=ws_id, v=CURRENT_SCHEMA_VERSION, l=as_json(clean),
    )
    assert new is not None
    return {"schema_version": CURRENT_SCHEMA_VERSION, "revision": new["revision"], "layout": clean,
            "is_default": False, "migrated_from": None}


async def reset_layout(conn: AsyncConnection, user_id: uuid.UUID, ws_id: uuid.UUID) -> None:
    await execute(conn, "delete from core.dashboard_layouts where user_id = :u and workspace_id = :w", u=user_id, w=ws_id)


async def list_presets(conn: AsyncConnection, registry: ModuleRegistry, user_id: uuid.UUID,
                       ws_id: uuid.UUID) -> list[dict[str, Any]]:
    widgets = await available_widgets(conn, registry, ws_id)
    builtin = [{"id": name, "name": name.replace("-", " ").title(), "builtin": True,
                "layout": build_preset(name, widgets)} for name in BUILTIN_PRESETS]
    mine = await fetch_all(conn, "select id, name, schema_version, layout from core.dashboard_presets "
                                 "where user_id = :u and workspace_id = :w order by name", u=user_id, w=ws_id)
    custom = []
    for p in mine:
        _, layout = migrate_layout(p["schema_version"], p["layout"])
        custom.append({"id": str(p["id"]), "name": p["name"], "builtin": False, "layout": layout})
    return builtin + custom


async def save_preset(conn: AsyncConnection, registry: ModuleRegistry, user_id: uuid.UUID, ws_id: uuid.UUID,
                      name: str, layout: dict[str, Any]) -> dict[str, Any]:
    if name.lower().replace(" ", "-") in BUILTIN_PRESETS:
        raise Conflict("That name is used by a built-in preset")
    clean = normalise(layout, await available_widgets(conn, registry, ws_id))
    row = await fetch_one(
        conn,
        """insert into core.dashboard_presets (user_id, workspace_id, name, schema_version, layout)
           values (:u, :w, :n, :v, cast(:l as jsonb))
           on conflict (user_id, workspace_id, name) do update set layout = excluded.layout,
             schema_version = excluded.schema_version
           returning id, name""",
        u=user_id, w=ws_id, n=name, v=CURRENT_SCHEMA_VERSION, l=as_json(clean),
    )
    assert row is not None
    return {"id": str(row["id"]), "name": row["name"], "builtin": False, "layout": clean}


async def delete_preset(conn: AsyncConnection, user_id: uuid.UUID, ws_id: uuid.UUID, preset_id: uuid.UUID) -> None:
    n = await execute(conn, "delete from core.dashboard_presets where id = :p and user_id = :u and workspace_id = :w",
                      p=preset_id, u=user_id, w=ws_id)
    if not n:
        raise NotFound("Preset not found")


# --------------------------------------------------------------------------- nav
async def get_nav(conn: AsyncConnection, user_id: uuid.UUID, ws_id: uuid.UUID) -> dict[str, Any]:
    row = await fetch_one(conn, "select order_keys, hidden_keys, pinned, collapsed from core.user_nav_preferences "
                                "where user_id = :u and workspace_id = :w", u=user_id, w=ws_id)
    return row or {"order_keys": [], "hidden_keys": [], "pinned": [], "collapsed": False}


async def put_nav(conn: AsyncConnection, user_id: uuid.UUID, ws_id: uuid.UUID, prefs: dict[str, Any]) -> dict[str, Any]:
    await execute(
        conn,
        """insert into core.user_nav_preferences (user_id, workspace_id, order_keys, hidden_keys, pinned, collapsed)
           values (:u, :w, :o, :h, cast(:p as jsonb), :c)
           on conflict (user_id, workspace_id) do update set order_keys = excluded.order_keys,
             hidden_keys = excluded.hidden_keys, pinned = excluded.pinned, collapsed = excluded.collapsed,
             updated_at = now()""",
        u=user_id, w=ws_id, o=prefs["order_keys"], h=prefs["hidden_keys"], p=as_json(prefs["pinned"]),
        c=prefs["collapsed"],
    )
    return await get_nav(conn, user_id, ws_id)
