"""Dashboard layouts (§7) — the Phase 4 gate: layout survives reload and migrates from v1."""

import json

import asyncpg

from aayama_api.core.services.dashboard import CURRENT_SCHEMA_VERSION, migrate_layout


def test_v1_migration():
    v, layout = migrate_layout(1, {"widgets": [
        {"id": "a.x", "x": 4, "y": 0, "w": 4, "h": 3}, {"id": "a.y", "x": 0, "y": 0, "w": 4, "h": 3},
        {"id": "a.z", "x": 0, "y": 3, "w": 4, "h": 3, "visible": False}]})
    assert v == CURRENT_SCHEMA_VERSION
    assert layout["sm_order"] == ["a.y", "a.x"] and layout["hidden"] == ["a.z"]


async def test_layout_roundtrip_conflict_and_migration(api, make_user, migrated_dsn):
    u = await make_user("d")
    ws = await api.create_workspace(u, "Dash", modules=["projects"])
    base = f"/api/v1/workspaces/{ws['id']}/dashboard/layout"
    default = await api.req("GET", base, u, 200)
    assert default["is_default"] and {i["i"] for i in default["layout"]["items"]} == {"projects.active",
                                                                                      "projects.my_projects"}
    body = {"items": [{"i": "projects.active", "x": 0, "y": 0, "w": 1, "h": 1}], "sm_order": ["projects.active"],
            "hidden": ["projects.my_projects"]}
    saved = await api.req("PUT", base, u, 200, json=body, headers={"If-Match": '"layout-0"'})
    assert saved["layout"]["items"][0]["w"] == 4  # clamped to min_size
    await api.req("PUT", base, u, 412, json=body, headers={"If-Match": '"layout-0"'})
    again = await api.req("GET", base, u, 200)
    assert again["revision"] == 1 and again["layout"]["hidden"] == ["projects.my_projects"]
    conn = await asyncpg.connect(migrated_dsn)
    await conn.execute("update core.dashboard_layouts set schema_version = 1, layout = $1::jsonb where user_id = $2",
                       json.dumps({"widgets": [{"id": "projects.active", "x": 0, "y": 0, "w": 6, "h": 4}]}), u.id)
    await conn.close()
    migrated = await api.req("GET", base, u, 200)
    assert migrated["migrated_from"] == 1 and migrated["layout"]["items"][0]["i"] == "projects.active"
    presets = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/dashboard/presets", u, 200)
    assert [p["id"] for p in presets][:4] == ["overview", "focus", "money-heavy", "blank"]


async def test_nav_preferences(api, make_user):
    u = await make_user("n")
    ws = await api.create_workspace(u, "Nav")
    body = {"order_keys": ["projects", "tasks"], "hidden_keys": ["tasks"], "pinned": [{"type": "project", "id": "x"}],
            "collapsed": True}
    assert (await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/nav", u, 200, json=body))["collapsed"] is True
