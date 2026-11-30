"""People: CRUD, CSV batch validation, organisation-only, permissions, port, guard."""

import uuid

from aayama_api.sdk import get_registry
from modules.people.backend.domain import normalise_tags, valid_email, validate_row


def test_domain_rules():
    assert valid_email("a.b+c@example.co.in")
    assert not valid_email("not-an-email") and not valid_email("a@b") and not valid_email("a @b.com")
    assert normalise_tags("VIP, client;  vip ,") == ["vip", "client"]
    assert validate_row({"full_name": " ", "email": "x"}).errors == [
        ("full_name", "Name is required"), ("email", "“x” is not a valid email address")]


async def _org_ws(api, make_user):
    owner, editor, viewer = await make_user("own"), await make_user("ed"), await make_user("vw")
    org = await api.create_org(owner, "People Org")
    ws = await api.create_workspace(owner, "People Office", org_id=org["id"], modules=["people"])
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    return owner, editor, viewer, ws


async def test_crud_and_events(api, make_user, dispatcher):
    owner, editor, viewer, ws = await _org_ws(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/people"
    p = await api.req("POST", base, editor, 201, json={
        "full_name": "Asha Rao", "email": "Asha@Example.com", "company": "Acme", "tags": ["VIP", "client"],
        "linked_user_id": str(viewer.id)})
    assert p["email"] == "asha@example.com" and p["tags"] == ["vip", "client"] and p["linked_user_name"]
    await api.req("POST", base, editor, 409, json={"full_name": "Dup", "email": "asha@example.com"})
    await api.req("POST", base, editor, 422, json={"full_name": "Bad", "email": "nope"})
    await api.req("POST", base, viewer, 403, json={"full_name": "Nope"})

    r = await api.c.get(f"{base}/{p['id']}", headers=viewer.headers)
    assert r.status_code == 200
    etag = r.headers["etag"]
    await api.req("PATCH", f"{base}/{p['id']}", viewer, 403, json={"title": "CFO"})
    up = await api.req("PATCH", f"{base}/{p['id']}", editor, 200, json={"title": "CFO"}, headers={"If-Match": etag})
    assert up["title"] == "CFO" and up["company"] == "Acme"
    await api.req("PATCH", f"{base}/{p['id']}", editor, 412, json={"title": "CEO"}, headers={"If-Match": etag})

    listing = await api.req("GET", base, viewer, 200, params={"tag": "vip"})
    assert [x["id"] for x in listing["items"]] == [p["id"]]
    assert (await api.req("GET", base, viewer, 200, params={"q": "acme"}))["items"][0]["id"] == p["id"]
    assert (await api.req("GET", f"{base}/tags", viewer, 200))[0]["count"] == 1
    found = await api.req("GET", "/api/v1/search", viewer, 200, params={"q": "asha", "workspace_id": ws["id"]})
    assert any(f["type"] == "person" and f["path"] == f"people?person={p['id']}" for f in found)

    await dispatcher.drain()
    tl = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", owner, 200)
    types = [e["event_type"] for e in tl["items"]]
    assert "person.created@1" in types and "person.updated@1" in types

    await api.req("DELETE", f"{base}/{p['id']}", viewer, 403)
    await api.req("DELETE", f"{base}/{p['id']}", editor, 204)
    await api.req("GET", f"{base}/{p['id']}", owner, 404)


async def test_csv_batch_validation(api, make_user):
    owner, _, _, ws = await _org_ws(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/people"
    await api.req("POST", base, owner, 201, json={"full_name": "Existing", "email": "taken@example.com"})
    res = await api.req("POST", f"{base}/import", owner, 200, json={"rows": [
        {"full_name": "Good One", "email": "one@example.com", "tags": "lead;india"},
        {"full_name": "Bad Email", "email": "bad@@example"},
        {"full_name": "", "email": "noname@example.com"},
        {"full_name": "Good Two", "phone": "+91 98450 00000"},
        {"full_name": "Taken", "email": "TAKEN@example.com"},
        {"full_name": "Dup in batch", "email": "one@example.com"},
    ]})
    assert res["created"] == 2
    assert [(e["row"], e["field"]) for e in res["errors"]] == [(2, "email"), (3, "full_name"), (5, "email"), (6, "email")]
    names = {p["full_name"] for p in (await api.req("GET", base, owner, 200))["items"]}
    assert names == {"Existing", "Good One", "Good Two"}
    one = next(p for p in (await api.req("GET", base, owner, 200, params={"q": "Good One"}))["items"])
    assert one["tags"] == ["lead", "india"]


async def test_not_allowed_in_personal_workspaces(api, make_user):
    u = await make_user("solo")
    ws = await api.create_workspace(u, "Solo", modules=["people"])
    assert "people" not in ws["modules"]
    r = await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/people", u, 422, json={"enabled": True})
    assert "not available" in r["detail"]
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/people", u, 404)


async def test_guard_outsider_and_port(api, make_user, engine):
    owner, _, _, ws = await _org_ws(api, make_user)
    outsider = await make_user("out")
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/people", outsider, 404)
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/people", owner, 201,
                  json={"full_name": "Port Person", "email": "port@example.com"})
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/people", owner, 200, json={"enabled": False})
    r = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/people", owner, 404)
    assert r["type"].endswith("module-disabled")

    port = get_registry().get_port("people")
    async with engine.connect() as conn:
        found = await port.find_by_email(conn, uuid.UUID(ws["id"]), "PORT@example.com")
        assert found is not None and found["full_name"] == "Port Person"
        assert await port.find_by_email(conn, uuid.UUID(ws["id"]), "nobody@example.com") is None
