"""Projects, owners, members (§5) — the Phase 2 gate."""

import asyncpg
import pytest


@pytest.fixture
async def office(api, make_user):
    priya, ravi, meera, anil, guest = [await make_user(n) for n in ("priya", "ravi", "meera", "anil", "guest")]
    org = await api.create_org(priya, "Cfoverse Office Org")
    ws = await api.create_workspace(priya, "Cfoverse Office", org_id=org["id"], modules=["projects"])
    for u in (ravi, meera, anil):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", priya, 201, json={"user_id": str(u.id)})
    gcode = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", priya, 201,
                           json={"default_role": "guest"}))["code"]
    await api.join(guest, gcode)
    return {"ws": ws, "org": org, "priya": priya, "ravi": ravi, "meera": meera, "anil": anil, "guest": guest}


async def test_project_roles_and_visibility(api, office):
    ws, priya, ravi, meera, anil, guest = (office[k] for k in ("ws", "priya", "ravi", "meera", "anil", "guest"))
    base = f"/api/v1/workspaces/{ws['id']}/projects"
    p = await api.req("POST", base, priya, 201, json={"name": "Auth Platform Revamp", "status": "active"})
    assert p["owner"]["id"] == str(priya.id) and p["slug"] == "auth-platform-revamp"
    for u, role in ((ravi, "lead"), (meera, "contributor"), (anil, "viewer"), (guest, "viewer")):
        await api.req("POST", f"{base}/{p['id']}/members", priya, 201, json={"user_id": str(u.id), "role": role})
    # members see only projects they are added to
    other = await api.req("POST", base, ravi, 201, json={"name": "Client Portal"})
    assert [x["name"] for x in await api.req("GET", base, anil, 200)] == ["Auth Platform Revamp"]
    await api.req("GET", f"{base}/{other['id']}", anil, 404)
    # guest sees the workspace (through the project) but only that project
    assert [w["name"] for w in await api.req("GET", "/api/v1/workspaces", guest, 200)] == ["Cfoverse Office"]
    assert [x["name"] for x in await api.req("GET", base, guest, 200)] == ["Auth Platform Revamp"]
    # roles
    await api.req("PATCH", f"{base}/{p['id']}", ravi, 403, json={"description": "lead cannot edit settings"})
    await api.req("PATCH", f"{base}/{p['id']}", priya, 200, json={"description": "owner can"})
    lst = await api.req("GET", base, priya, 200)
    auth = next(x for x in lst if x["name"] == "Auth Platform Revamp")
    assert auth["member_count"] == 5 and len(auth["members_preview"]) == 4


async def test_transfer_ownership_blocks_owner_removal(api, office):
    ws, priya, ravi = office["ws"], office["priya"], office["ravi"]
    base = f"/api/v1/workspaces/{ws['id']}/projects"
    p = await api.req("POST", base, priya, 201, json={"name": "Transfer Me"})
    await api.req("DELETE", f"{base}/{p['id']}/members/{priya.id}", priya, 409)
    await api.req("PUT", f"{base}/{p['id']}/owner", priya, 200, json={"user_id": str(ravi.id)})
    members = {m["user_id"]: m["role"] for m in await api.req("GET", f"{base}/{p['id']}/members", ravi, 200)}
    assert members == {str(ravi.id): "owner", str(priya.id): "lead"}
    # priya is still workspace manager, so she keeps the manager override
    await api.req("DELETE", f"{base}/{p['id']}/members/{priya.id}", ravi, 204)


async def test_project_owner_invariant_enforced_by_db(office, migrated_dsn):
    conn = await asyncpg.connect(migrated_dsn)
    try:
        with pytest.raises(asyncpg.exceptions.CheckViolationError):
            async with conn.transaction():
                await conn.execute(
                    "insert into core.projects (workspace_id, owner_id, name, slug) values ($1, $2, 'x', 'x-inv')",
                    office["ws"]["id"], office["priya"].id)
    finally:
        await conn.close()


async def test_etag_and_idempotency(api, office):
    ws, priya = office["ws"], office["priya"]
    base = f"/api/v1/workspaces/{ws['id']}/projects"
    key = {"Idempotency-Key": "create-once-1"}
    a = await api.req("POST", base, priya, 201, json={"name": "Idem"}, headers=key)
    b = await api.req("POST", base, priya, 201, json={"name": "Idem"}, headers=key)
    assert a["id"] == b["id"]
    r = await api.c.get(f"{base}/{a['id']}", headers=priya.headers)
    etag = r.headers["etag"]
    await api.req("PATCH", f"{base}/{a['id']}", priya, 200, json={"color": "#123456"}, headers={"If-Match": etag})
    await api.req("PATCH", f"{base}/{a['id']}", priya, 412, json={"color": "#654321"}, headers={"If-Match": etag})


async def test_disabled_projects_module_blocks_every_route(api, office):
    ws, priya = office["ws"], office["priya"]
    base = f"/api/v1/workspaces/{ws['id']}/projects"
    p = await api.req("POST", base, priya, 201, json={"name": "Toggle Me"})
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/projects", priya, 200, json={"enabled": False})
    for method, url in (("GET", f"{base}/{p['id']}"), ("GET", f"{base}/by-slug/{p['slug']}"),
                        ("GET", f"{base}/{p['id']}/members"), ("DELETE", f"{base}/{p['id']}")):
        r = await api.req(method, url, priya, 404)
        assert r["type"].endswith("module-disabled")
    assert await api.req("GET", f"/api/v1/search?q=Toggle&workspace_id={ws['id']}", priya, 200) == []
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/projects", priya, 200, json={"enabled": True})
    await api.req("GET", f"{base}/{p['id']}", priya, 200)


async def test_outsider_gets_404_on_permissions_and_archive(api, office, make_user):
    outsider = await make_user("out")
    ws = office["ws"]
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/permissions", outsider, 404)
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/archive", outsider, 404)
