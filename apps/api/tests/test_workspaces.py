"""Workspaces, slugs, privacy, module lifecycle and audit."""

import asyncpg


async def test_personal_workspace_and_slug(api, make_user):
    u = await make_user("p")
    ws = await api.create_workspace(u, "Home Admin", modules=["projects"])
    assert ws["type"] == "personal" and ws["slug"].startswith("home-admin") and ws["role"] == "manager"
    assert "projects" in ws["modules"]
    ws2 = await api.create_workspace(await make_user("q"), "Home Admin")
    assert ws2["slug"] != ws["slug"]
    await api.req("POST", "/api/v1/workspaces", u, 409, json={"name": "home admin"})
    me = await api.req("GET", "/api/v1/me", u, 200)
    assert me["needs_onboarding"] is False


async def test_reserved_slug_gets_suffix(api, make_user):
    ws = await api.create_workspace(await make_user("r"), "Settings")
    assert ws["slug"] != "settings"


async def test_personal_workspace_private_from_org_admin(api, make_user):
    owner, admin = await make_user("o"), await make_user("a")
    org = await api.create_org(owner, "Privacy Org")
    personal = await api.create_workspace(admin, "My Private")
    await api.join(admin, org["join_code"]["code"])
    await api.req("GET", f"/api/v1/workspaces/{personal['id']}", owner, 404)
    await api.req("POST", f"/api/v1/workspaces/{personal['id']}/members", admin, 403, json={"user_id": str(owner.id)})


async def test_slug_change_once_with_redirect(api, make_user):
    u = await make_user("s")
    ws = await api.create_workspace(u, "Atlas Freelance")
    await api.req("PATCH", f"/api/v1/workspaces/{ws['id']}", u, 200, json={"slug": f"atlas-{ws['id'][-6:]}"})
    old = await api.req("GET", f"/api/v1/workspaces/by-slug/{ws['slug']}", u, 200)
    assert old["redirected"] is True and old["id"] == ws["id"]
    await api.req("PATCH", f"/api/v1/workspaces/{ws['id']}", u, 409, json={"slug": f"again-{ws['id'][-6:]}"})


async def test_module_toggle_audit_and_guard(api, make_user, migrated_dsn):
    u = await make_user("m")
    ws = await api.create_workspace(u, "Toggle", modules=[])
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/projects", u, 404)
    out = await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/projects", u, 200, json={"enabled": True})
    assert out["changed"] == ["projects"]
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/projects", u, 200)
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/projects", u, 200, json={"enabled": False})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/modules/projects/purge", u, 422, json={"confirm": "nope"})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/modules/projects/purge", u, 204, json={"confirm": "projects"})
    conn = await asyncpg.connect(migrated_dsn)
    actions = [r["action"] for r in await conn.fetch(
        "select action from core.audit_log where workspace_id = $1 and data->>'module' = 'projects' order by created_at",
        ws["id"])]
    await conn.close()
    assert [a for a in actions if a.startswith("module.")] == ["module.installed", "module.disabled", "module.purged"]


async def test_member_requests_module_change(api, make_user):
    owner, m = await make_user("o"), await make_user("m")
    org = await api.create_org(owner, "Req Org")
    ws = await api.create_workspace(owner, "Office", org_id=org["id"], modules=[])
    await api.join(m, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201, json={"user_id": str(m.id)})
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/projects", m, 403, json={"enabled": True})
    req = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/module-requests", m, 201,
                        json={"module_key": "projects", "enable": True})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/module-requests/{req['id']}", owner, 200,
                  json={"approve": True})
    mods = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/modules", m, 200)
    assert next(x for x in mods if x["key"] == "projects")["status"] == "enabled"


async def test_archive_makes_read_only_and_delete_restore(api, make_user):
    u = await make_user("a")
    ws = await api.create_workspace(u, "Archivable", modules=["projects"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/archive", u, 200)
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", u, 403, json={"name": "Nope"})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/unarchive", u, 200)
    await api.req("DELETE", f"/api/v1/workspaces/{ws['id']}", u, 422, json={"confirm_name": "wrong"})
    await api.req("DELETE", f"/api/v1/workspaces/{ws['id']}", u, 204, json={"confirm_name": "Archivable"})
    assert [d["id"] for d in await api.req("GET", "/api/v1/workspaces/deleted", u, 200)] == [ws["id"]]
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/restore", u, 200)
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}", u, 200)
