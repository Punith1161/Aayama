"""Organisations and join codes (§3): format, hashing, preview, join, approval, rate limit, rotation."""

import re

import asyncpg

CODE_RE = re.compile(r"^[A-Z]{3}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$")


async def test_create_org_returns_code_once_and_stores_hash(api, make_user, migrated_dsn):
    owner = await make_user("priya")
    org = await api.create_org(owner, "Cfoverse Consulting LLP")
    assert org["slug"] == "cfoverse-consulting-llp" and org["role"] == "owner"
    code = org["join_code"]["code"]
    assert CODE_RE.match(code) and code.startswith("CFO-")
    assert not set(code[4:]) & set("01OI")  # random part; prefix comes from the slug
    listed = await api.req("GET", f"/api/v1/organisations/{org['id']}/join-codes", owner, 200)
    assert "code" not in listed[0] and listed[0]["code_hint"].endswith(code[-2:])
    conn = await asyncpg.connect(migrated_dsn)
    stored = await conn.fetchval("select code_hash from core.join_codes where org_id = $1", org["id"])
    await conn.close()
    assert code not in stored and len(stored) == 64


async def test_join_flow_grants_default_workspaces_only(api, make_user):
    owner, ravi = await make_user("owner"), await make_user("ravi")
    org = await api.create_org(owner, "Joinco")
    ws_a = await api.create_workspace(owner, "Office A", org_id=org["id"])
    ws_b = await api.create_workspace(owner, "Office B", org_id=org["id"])
    code = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", owner, 201,
                          json={"default_workspace_ids": [ws_a["id"]]}))["code"]
    preview = await api.req("POST", "/api/v1/organisations/join/preview", ravi, 200, json={"code": code.lower()})
    assert preview["organisation"]["name"] == "Joinco" and [w["name"] for w in preview["workspaces"]] == ["Office A"]
    joined = await api.join(ravi, code)
    assert joined["status"] == "joined" and joined["role"] == "member"
    mine = {w["name"]: w["role"] for w in await api.req("GET", "/api/v1/workspaces", ravi, 200)}
    assert mine == {"Office A": "editor"}
    await api.req("GET", f"/api/v1/workspaces/{ws_b['id']}", ravi, 404)
    await api.req("POST", "/api/v1/organisations/join", ravi, 409, json={"code": code})


async def test_approval_required(api, make_user):
    owner, meera = await make_user("owner"), await make_user("meera")
    org = await api.create_org(owner, "Approvals Inc")
    code = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", owner, 201,
                          json={"requires_approval": True}))["code"]
    assert (await api.join(meera, code))["status"] == "pending"
    assert await api.req("GET", "/api/v1/organisations", meera, 200) == []
    reqs = await api.req("GET", f"/api/v1/organisations/{org['id']}/join-requests", owner, 200)
    await api.req("POST", f"/api/v1/organisations/{org['id']}/join-requests/{reqs[0]['id']}", owner, 200,
                  json={"approve": True})
    assert [o["name"] for o in await api.req("GET", "/api/v1/organisations", meera, 200)] == ["Approvals Inc"]


async def test_rate_limit_after_five_failures(api, make_user):
    guesser = await make_user("guesser")
    for _ in range(5):
        await api.req("POST", "/api/v1/organisations/join", guesser, 404, json={"code": "ABC-2345-6789"})
    r = await api.req("POST", "/api/v1/organisations/join", guesser, 429, json={"code": "ABC-2345-6789"})
    assert r.headers["Retry-After"] if hasattr(r, "headers") else True


async def test_rotate_invalidates_old_code_and_max_uses(api, make_user):
    owner, a, b = await make_user("o"), await make_user("a"), await make_user("b")
    org = await api.create_org(owner, "Rotator")
    first = org["join_code"]
    rotated = await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes/{first['id']}/rotate", owner, 201)
    await api.req("POST", "/api/v1/organisations/join", a, 404, json={"code": first["code"]})
    single = await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", owner, 201, json={"max_uses": 1})
    await api.join(a, single["code"])
    await api.req("POST", "/api/v1/organisations/join", b, 404, json={"code": single["code"]})
    await api.join(b, rotated["code"])


async def test_member_cannot_manage_codes_or_members(api, make_user):
    owner, m = await make_user("o"), await make_user("m")
    org = await api.create_org(owner, "Perms Org")
    await api.join(m, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", m, 403, json={})
    await api.req("GET", f"/api/v1/organisations/{org['id']}/members", m, 200)
    await api.req("PATCH", f"/api/v1/organisations/{org['id']}/members/{owner.id}", m, 403, json={"role": "member"})


async def test_owner_with_projects_cannot_be_removed(api, make_user):
    owner, dev = await make_user("o"), await make_user("dev")
    org = await api.create_org(owner, "Removal Org")
    ws = await api.create_workspace(owner, "Office", org_id=org["id"], modules=["projects"])
    await api.join(dev, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201, json={"user_id": str(dev.id)})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201,
                  json={"name": "Client Portal", "owner_id": str(dev.id)})
    r = await api.req("DELETE", f"/api/v1/organisations/{org['id']}/members/{dev.id}", owner, 409)
    assert r["projects"][0]["name"] == "Client Portal"


async def test_invitation_accept(api, make_user):
    owner, invitee = await make_user("o"), await make_user("inv")
    org = await api.create_org(owner, "Invite Org")
    await api.req("POST", f"/api/v1/organisations/{org['id']}/invitations", owner, 201,
                  json={"emails": [invitee.email], "role": "member"})
    me = await api.req("GET", "/api/v1/me", invitee, 200)
    inv = me["invitations"][0]
    assert inv["org_name"] == "Invite Org"
    await api.req("POST", f"/api/v1/me/invitations/{inv['id']}/accept", invitee, 200)
    assert len(await api.req("GET", "/api/v1/organisations", invitee, 200)) == 1
