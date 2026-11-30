"""RLS: sign in as several users (role `authenticated` + JWT claims) and prove isolation."""

import json

import asyncpg
import pytest


async def as_user(conn, user_id, email="x@example.com"):
    await conn.execute("select set_config('request.jwt.claims', $1, true)",
                       json.dumps({"sub": str(user_id), "email": email, "role": "authenticated"}))
    await conn.execute("set local role authenticated")


async def count(dsn, user, sql, *args):
    conn = await asyncpg.connect(dsn)
    try:
        async with conn.transaction():
            await as_user(conn, user.id, user.email)
            return await conn.fetchval(sql, *args)
    finally:
        await conn.close()


async def test_rls_isolation(api, make_user, migrated_dsn):
    owner, member, outsider, guest = (
        await make_user("own"), await make_user("mem"), await make_user("out"), await make_user("gst"))
    org = await api.create_org(owner, "RLS Org")
    ws = await api.create_workspace(owner, "RLS Office", org_id=org["id"], modules=["projects"])
    personal = await api.create_workspace(owner, "RLS Personal")
    await api.join(member, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201, json={"user_id": str(member.id)})
    gcode = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", owner, 201,
                           json={"default_role": "guest"}))["code"]
    await api.join(guest, gcode)
    base = f"/api/v1/workspaces/{ws['id']}/projects"
    shared = await api.req("POST", base, owner, 201, json={"name": "Shared"})
    await api.req("POST", base, owner, 201, json={"name": "Secret"})
    await api.req("POST", f"{base}/{shared['id']}/members", owner, 201, json={"user_id": str(guest.id), "role": "viewer"})
    await api.req("POST", f"{base}/{shared['id']}/members", owner, 201, json={"user_id": str(member.id)})

    q_orgs = "select count(*) from core.organisations where id = $1"
    q_ws = "select count(*) from core.workspaces where id = $1"
    q_proj = "select count(*) from core.projects where workspace_id = $1"

    assert await count(migrated_dsn, owner, q_orgs, org["id"]) == 1
    assert await count(migrated_dsn, outsider, q_orgs, org["id"]) == 0
    assert await count(migrated_dsn, owner, q_proj, ws["id"]) == 2
    assert await count(migrated_dsn, member, q_proj, ws["id"]) == 1      # only projects they're added to
    assert await count(migrated_dsn, guest, q_proj, ws["id"]) == 1
    assert await count(migrated_dsn, outsider, q_proj, ws["id"]) == 0
    assert await count(migrated_dsn, guest, q_ws, ws["id"]) == 1         # via project
    # personal workspace invisible even to fellow org members
    assert await count(migrated_dsn, member, q_ws, personal["id"]) == 0
    assert await count(migrated_dsn, owner, q_ws, personal["id"]) == 1
    # secrets never readable
    assert await count(migrated_dsn, owner, "select count(*) from core.dashboard_layouts where user_id <> $1",
                       owner.id) == 0
    with pytest.raises(asyncpg.exceptions.InsufficientPrivilegeError):
        await count(migrated_dsn, owner, "select count(*) from core.join_codes")
    # no writes through RLS
    with pytest.raises(asyncpg.exceptions.InsufficientPrivilegeError):
        await count(migrated_dsn, owner, "update core.workspaces set name = 'hacked' where id = $1 returning 1",
                    ws["id"])


async def test_every_core_table_has_rls(migrated_dsn):
    conn = await asyncpg.connect(migrated_dsn)
    rows = await conn.fetch("""select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
                               where n.nspname = 'core' and c.relkind = 'r' and not c.relrowsecurity""")
    await conn.close()
    assert [r["relname"] for r in rows] == []
