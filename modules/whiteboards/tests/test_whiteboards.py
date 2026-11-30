"""Whiteboards: CRUD, optimistic concurrency on snapshots, size cap, permissions, events, links/search."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import asyncpg

from modules.whiteboards.backend import domain


def base(ws: dict[str, Any]) -> str:
    return f"/api/v1/workspaces/{ws['id']}/whiteboards"


SNAP = {
    "format": "excalidraw", "version": 1,
    "elements": [{"id": "r1", "type": "rectangle", "x": 0, "y": 0, "width": 120, "height": 80, "version": 3,
                  "versionNonce": 1, "isDeleted": False}],
    "appState": {"viewBackgroundColor": "#ffffff", "gridSize": 20, "gridStep": 5},
    "files": {},
}
LEGACY = {"document": {"store": {"shape:1": {"id": "shape:1", "typeName": "shape"}}, "schema": {"schemaVersion": 2}}}


def test_domain_rules():
    now = datetime.now(UTC)
    assert domain.should_emit_update(None, now)
    assert not domain.should_emit_update(now - timedelta(minutes=9), now)
    assert domain.should_emit_update(now - timedelta(minutes=10), now)
    assert domain.revision_etag(3) == '"3"'
    assert domain.thumbnail_ok("  <svg xmlns='http://www.w3.org/2000/svg'/>")
    assert not domain.thumbnail_ok("<script>alert(1)</script>")
    assert domain.snapshot_problem({}) is None
    assert domain.snapshot_problem(SNAP) is None
    assert domain.snapshot_problem(LEGACY) is None   # pre-Excalidraw boards still round-trip
    assert domain.snapshot_problem({"format": "tldraw"})
    assert domain.snapshot_problem({"format": "excalidraw", "elements": {}})
    assert domain.snapshot_problem({"format": "excalidraw", "elements": [], "files": []})


async def outbox_types(dsn: str, ws_id: str) -> list[str]:
    conn = await asyncpg.connect(dsn)
    try:
        rows = await conn.fetch("select type from core.outbox where workspace_id = $1 and type like 'whiteboard.%' "
                                "order by occurred_at", uuid.UUID(ws_id))
        return [r["type"] for r in rows]
    finally:
        await conn.close()


async def test_crud_snapshot_concurrency_and_events(api, make_user, migrated_dsn, dispatcher):
    u = await make_user("wb")
    ws = await api.create_workspace(u, modules=["whiteboards"])
    b = await api.req("POST", base(ws), u, 201, json={"title": "Roadmap sketch"})
    assert b["revision"] == 1 and b["snapshot"] == {}

    r = await api.c.get(f"{base(ws)}/{b['id']}", headers=u.headers)
    assert r.status_code == 200 and r.headers["etag"] == '"1"'

    url = f"{base(ws)}/{b['id']}/snapshot"
    await api.req("PUT", url, u, 428, json={"snapshot": SNAP})
    saved = await api.req("PUT", url, u, 200, json={"snapshot": SNAP, "thumbnail_svg": "<svg></svg>"},
                          headers={"If-Match": '"1"'})
    assert saved["revision"] == 2
    await api.req("PUT", url, u, 412, json={"snapshot": {}}, headers={"If-Match": '"1"'})   # stale
    saved = await api.req("PUT", url, u, 200, json={"snapshot": SNAP}, headers={"If-Match": '"2"'})
    assert saved["revision"] == 3

    got = await api.req("GET", f"{base(ws)}/{b['id']}", u, 200)
    assert got["snapshot"] == SNAP and got["thumbnail_svg"] == "<svg></svg>" and got["revision"] == 3

    upd = await api.req("PATCH", f"{base(ws)}/{b['id']}", u, 200, json={"title": "Renamed"})
    assert upd["title"] == "Renamed" and upd["revision"] == 3   # metadata edits don't invalidate the canvas

    listing = await api.req("GET", base(ws), u, 200)
    assert [x["id"] for x in listing["items"]] == [b["id"]] and "snapshot" not in listing["items"][0]
    assert (await api.req("GET", f"{base(ws)}?q=renam", u, 200))["items"]
    assert not (await api.req("GET", f"{base(ws)}?q=zzz", u, 200))["items"]

    # two snapshot saves inside 10 minutes → only one whiteboard.updated
    assert await outbox_types(migrated_dsn, ws["id"]) == ["whiteboard.created", "whiteboard.updated"]

    found = await api.req("GET", f"/api/v1/search?q=Renamed&workspace_id={ws['id']}", u, 200)
    assert any(x["type"] == "whiteboard" and x["id"] == b["id"] for x in found)

    await api.req("DELETE", f"{base(ws)}/{b['id']}", u, 204)
    await api.req("GET", f"{base(ws)}/{b['id']}", u, 404)
    assert (await outbox_types(migrated_dsn, ws["id"]))[-1] == "whiteboard.deleted"
    await dispatcher.drain()


async def test_oversized_snapshot_rejected(api, make_user):
    u = await make_user("big")
    ws = await api.create_workspace(u, modules=["whiteboards"])
    b = await api.req("POST", base(ws), u, 201, json={"title": "Huge"})
    big = {"store": {"blob": "x" * (domain.MAX_SNAPSHOT_BYTES + 10)}}
    r = await api.req("PUT", f"{base(ws)}/{b['id']}/snapshot", u, 413, json={"snapshot": big},
                      headers={"If-Match": '"1"'})
    assert "limit" in r["detail"]
    await api.req("PUT", f"{base(ws)}/{b['id']}/snapshot", u, 422,
                  json={"snapshot": {}, "thumbnail_svg": "<script>x</script>"}, headers={"If-Match": '"1"'})
    await api.req("PUT", f"{base(ws)}/{b['id']}/snapshot", u, 422,
                  json={"snapshot": {"format": "excalidraw", "elements": "nope"}}, headers={"If-Match": '"1"'})


async def test_legacy_snapshot_then_excalidraw_and_thumbnail_clear(api, make_user):
    u = await make_user("legacy")
    ws = await api.create_workspace(u, modules=["whiteboards"])
    b = await api.req("POST", base(ws), u, 201, json={"title": "Old board"})
    url = f"{base(ws)}/{b['id']}/snapshot"
    await api.req("PUT", url, u, 200, json={"snapshot": LEGACY, "thumbnail_svg": "<svg></svg>"},
                  headers={"If-Match": '"1"'})
    assert (await api.req("GET", f"{base(ws)}/{b['id']}", u, 200))["snapshot"] == LEGACY
    # the new editor replaces the old content; an empty board clears the thumbnail with null
    await api.req("PUT", url, u, 200, json={"snapshot": {**SNAP, "elements": []}, "thumbnail_svg": None},
                  headers={"If-Match": '"2"'})
    got = await api.req("GET", f"{base(ws)}/{b['id']}", u, 200)
    assert got["snapshot"]["format"] == "excalidraw" and got["thumbnail_svg"] is None


async def test_permissions_visibility_and_guard(api, make_user):
    owner, viewer, member, outsider = (await make_user("o"), await make_user("v"), await make_user("m"),
                                       await make_user("x"))
    org = await api.create_org(owner, "WB Org")
    ws = await api.create_workspace(owner, "WB Office", org_id=org["id"], modules=["whiteboards", "projects"])
    for user, role in ((viewer, "viewer"), (member, "editor")):
        await api.join(user, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(user.id), "role": role})
    project = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Secret"})
    public = await api.req("POST", base(ws), owner, 201, json={"title": "Public board"})
    secret = await api.req("POST", base(ws), owner, 201, json={"title": "Secret board", "project_id": project["id"]})

    # viewer: read-only
    await api.req("GET", f"{base(ws)}/{public['id']}", viewer, 200)
    await api.req("POST", base(ws), viewer, 403, json={"title": "Nope"})
    await api.req("PUT", f"{base(ws)}/{public['id']}/snapshot", viewer, 403, json={"snapshot": {}},
                  headers={"If-Match": '"1"'})
    await api.req("DELETE", f"{base(ws)}/{public['id']}", viewer, 403)
    # editor can write workspace boards but cannot see project boards they're not a member of
    await api.req("PUT", f"{base(ws)}/{public['id']}/snapshot", member, 200, json={"snapshot": {}},
                  headers={"If-Match": '"1"'})
    listing = await api.req("GET", base(ws), member, 200)
    assert [x["id"] for x in listing["items"]] == [public["id"]]
    await api.req("GET", f"{base(ws)}/{secret['id']}", member, 404)
    found = await api.req("GET", f"/api/v1/search?q=board&workspace_id={ws['id']}", member, 200)
    assert {x["id"] for x in found if x["type"] == "whiteboard"} == {public["id"]}
    # linkable resolution respects visibility too
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/links", owner, 201, json={
        "source_type": "project", "source_id": project["id"], "target_type": "whiteboard", "target_id": secret["id"]})
    links = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/links?entity_type=project&entity_id={project['id']}",
                          owner, 200)
    assert [(x["entity"]["type"], x["entity"]["path"]) for x in links] == [("whiteboard", f"whiteboards/{secret['id']}")]
    # creating in a project from another workspace is rejected
    other = await api.create_workspace(owner, "Other", modules=["projects"])
    foreign = await api.req("POST", f"/api/v1/workspaces/{other['id']}/projects", owner, 201, json={"name": "F"})
    await api.req("POST", base(ws), owner, 422, json={"title": "X", "project_id": foreign["id"]})

    await api.req("GET", base(ws), outsider, 404)
    plain = await api.create_workspace(owner, "No boards", modules=[])
    r = await api.req("GET", base(plain), owner, 404)
    assert r["type"].endswith("module-disabled")
