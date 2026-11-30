"""Clients: CRUD, contacts, permissions/guard, events, linkables/search and the public port."""

import uuid

from aayama_api.core import db
from aayama_api.core.registry import get_registry
from modules.clients.backend.domain import contains_pattern, port_view


def base(ws):
    return f"/api/v1/workspaces/{ws['id']}/clients"


async def org_ws(api, make_user, modules=("clients",)):
    owner, editor, viewer, outsider = (await make_user("own"), await make_user("ed"), await make_user("vw"),
                                       await make_user("out"))
    org = await api.create_org(owner, f"Clients Org {uuid.uuid4().hex[:4]}")
    ws = await api.create_workspace(owner, "Client Office", org_id=org["id"], modules=list(modules))
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    return ws, owner, editor, viewer, outsider


def test_like_pattern_escapes_wildcards():
    assert contains_pattern("50%_off") == "%50\\%\\_off%"
    assert contains_pattern("  ") is None
    assert port_view({"id": 1, "name": "A", "email": "", "currency": "INR", "payment_terms_days": 15,
                      "billing_address": "", "notes": "secret"}) == {
        "id": 1, "name": "A", "email": "", "currency": "INR", "payment_terms_days": 15, "billing_address": ""}


async def test_client_crud_contacts_and_events(api, make_user, dispatcher, engine):
    u = await make_user("free")
    ws = await api.create_workspace(u, "Freelance", modules=["clients"])
    c = await api.req("POST", base(ws), u, 201, json={
        "name": "Acme Ltd", "company": "Acme", "email": "ap@acme.test", "currency": "usd",
        "default_rate_minor": 500000, "payment_terms_days": 30,
        "contacts": [{"name": "Jane", "email": "jane@acme.test", "role": "Finance"}],
    })
    assert c["currency"] == "USD" and c["payment_terms_days"] == 30 and len(c["contacts"]) == 1
    default = await api.req("POST", base(ws), u, 201, json={"name": "Beta"})
    assert len(default["currency"]) == 3 and default["payment_terms_days"] == 15

    r = await api.req("GET", f"{base(ws)}/{c['id']}", u, 200)
    etag = (await api.c.get(f"{base(ws)}/{c['id']}", headers=u.headers)).headers["etag"]
    await api.req("PATCH", f"{base(ws)}/{c['id']}", u, 412, json={"notes": "x"}, headers={"If-Match": 'W/"stale"'})
    upd = await api.req("PATCH", f"{base(ws)}/{c['id']}", u, 200, json={"notes": "Pays late", "default_rate_minor": None},
                        headers={"If-Match": etag})
    assert upd["notes"] == "Pays late" and upd["default_rate_minor"] is None and r["notes"] == ""

    contact = await api.req("POST", f"{base(ws)}/{c['id']}/contacts", u, 201, json={"name": "Bob"})
    await api.req("PATCH", f"{base(ws)}/{c['id']}/contacts/{contact['id']}", u, 200, json={"role": "CEO"})
    detail = await api.req("GET", f"{base(ws)}/{c['id']}", u, 200)
    assert [x["role"] for x in detail["contacts"]] == ["Finance", "CEO"]
    await api.req("DELETE", f"{base(ws)}/{c['id']}/contacts/{contact['id']}", u, 204)
    await api.req("DELETE", f"{base(ws)}/{c['id']}/contacts/{contact['id']}", u, 404)

    listed = await api.req("GET", f"{base(ws)}?q=acm", u, 200)
    assert [x["name"] for x in listed["items"]] == ["Acme Ltd"]
    await api.req("PATCH", f"{base(ws)}/{c['id']}", u, 200, json={"archived": True})
    assert [x["name"] for x in (await api.req("GET", base(ws), u, 200))["items"]] == ["Beta"]
    assert len((await api.req("GET", f"{base(ws)}?include_archived=true", u, 200))["items"]) == 2
    page = await api.req("GET", f"{base(ws)}?include_archived=true&limit=1", u, 200)
    page2 = await api.req("GET", f"{base(ws)}?include_archived=true&limit=1&cursor={page['next_cursor']}", u, 200)
    assert page["items"][0]["name"] == "Acme Ltd" and page2["items"][0]["name"] == "Beta" and not page2["next_cursor"]

    async with engine.begin() as conn:
        rows = await db.fetch_all(conn, "select type, payload from core.outbox where workspace_id = :w "
                                        "and type like 'client.%' order by occurred_at", w=uuid.UUID(ws["id"]))
    assert [r["type"] for r in rows] == ["client.created", "client.created", "client.updated", "client.updated"]
    assert rows[0]["payload"]["path"] == f"clients?client={c['id']}" and rows[0]["payload"]["client_id"] == c["id"]

    await dispatcher.drain()
    tl = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline?entity_type=client&entity_id={c['id']}", u, 200)
    assert any("Acme Ltd" in e["summary"] for e in tl["items"])

    await api.req("DELETE", f"{base(ws)}/{c['id']}", u, 204)
    await api.req("GET", f"{base(ws)}/{c['id']}", u, 404)


async def test_validation(api, make_user):
    u = await make_user("val")
    ws = await api.create_workspace(u, "Val", modules=["clients"])
    await api.req("POST", base(ws), u, 422, json={"name": ""})
    await api.req("POST", base(ws), u, 422, json={"name": "X", "currency": "RUPEES"})
    await api.req("POST", base(ws), u, 422, json={"name": "X", "payment_terms_days": -1})
    await api.req("POST", base(ws), u, 422, json={"name": "X", "default_rate_minor": 1.5})
    await api.req("POST", base(ws), u, 422, json={"name": "X", "unknown": 1})


async def test_idempotent_create(api, make_user):
    u = await make_user("idem")
    ws = await api.create_workspace(u, "Idem", modules=["clients"])
    h = {"Idempotency-Key": str(uuid.uuid4())}
    a = await api.req("POST", base(ws), u, 201, json={"name": "Once"}, headers=h)
    b = await api.req("POST", base(ws), u, 201, json={"name": "Once"}, headers=h)
    assert a["id"] == b["id"]
    assert len((await api.req("GET", base(ws), u, 200))["items"]) == 1


async def test_permissions_and_guard(api, make_user):
    ws, owner, editor, viewer, outsider = await org_ws(api, make_user)
    c = await api.req("POST", base(ws), editor, 201, json={"name": "Shared client"})
    await api.req("GET", base(ws), viewer, 200)
    await api.req("GET", f"{base(ws)}/{c['id']}", viewer, 200)
    await api.req("POST", base(ws), viewer, 403, json={"name": "Nope"})
    await api.req("PATCH", f"{base(ws)}/{c['id']}", viewer, 403, json={"notes": "x"})
    await api.req("POST", f"{base(ws)}/{c['id']}/contacts", viewer, 403, json={"name": "x"})
    await api.req("DELETE", f"{base(ws)}/{c['id']}", viewer, 403)
    await api.req("GET", base(ws), outsider, 404)
    await api.req("GET", f"{base(ws)}/{c['id']}", outsider, 404)

    other = await api.create_workspace(owner, "Elsewhere", modules=["clients"])
    await api.req("GET", f"{base(other)}/{c['id']}", owner, 404)          # cross-workspace id → not found

    off = await api.create_workspace(owner, "No clients", modules=[])
    r = await api.req("GET", base(off), owner, 404)
    assert r["type"].endswith("module-disabled")


async def test_linkable_search_and_purge(api, make_user):
    ws, owner, editor, viewer, outsider = await org_ws(api, make_user, modules=("clients", "projects"))
    c = await api.req("POST", base(ws), owner, 201, json={"name": "Zebra Studios", "company": "Zebra"})
    p = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Site"})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/links", owner, 201, json={
        "source_type": "project", "source_id": p["id"], "target_type": "client", "target_id": c["id"]})
    links = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/links?entity_type=project&entity_id={p['id']}", owner, 200)
    assert [(x["entity"]["type"], x["entity"]["title"]) for x in links] == [("client", "Zebra Studios")]

    found = await api.req("GET", "/api/v1/search?q=zebra", viewer, 200)
    assert "Zebra Studios" in str(found)
    nothing = await api.req("GET", "/api/v1/search?q=zebra", outsider, 200)
    assert "Zebra Studios" not in str(nothing)

    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/clients", owner, 200, json={"enabled": False})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/modules/clients/purge", owner, 204, json={"confirm": "clients"})
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/clients", owner, 200, json={"enabled": True})
    assert (await api.req("GET", base(ws), owner, 200))["items"] == []


async def test_port(api, make_user, engine):
    u = await make_user("port")
    ws = await api.create_workspace(u, "Port", modules=["clients"])
    a = await api.req("POST", base(ws), u, 201, json={"name": "Alpha", "currency": "EUR", "payment_terms_days": 7,
                                                       "billing_address": "1 Road", "notes": "private"})
    b = await api.req("POST", base(ws), u, 201, json={"name": "Bravo"})
    await api.req("PATCH", f"{base(ws)}/{b['id']}", u, 200, json={"archived": True})
    port = get_registry().get_port("clients")
    ws_id = uuid.UUID(ws["id"])
    async with engine.begin() as conn:
        got = await port.get_client(conn, ws_id, uuid.UUID(a["id"]))
        assert got == {"id": uuid.UUID(a["id"]), "name": "Alpha", "email": "", "currency": "EUR",
                       "payment_terms_days": 7, "billing_address": "1 Road"}
        assert await port.get_client(conn, ws_id, uuid.uuid4()) is None
        assert await port.get_client(conn, uuid.uuid4(), uuid.UUID(a["id"])) is None   # other workspace
        assert (await port.get_client(conn, ws_id, uuid.UUID(b["id"])))["name"] == "Bravo"  # archived still resolves
        assert [x["name"] for x in await port.list_clients(conn, ws_id)] == ["Alpha"]
        assert [x["name"] for x in await port.list_clients(conn, ws_id, include_archived=True)] == ["Alpha", "Bravo"]
        assert [x["name"] for x in await port.list_clients(conn, ws_id, q="alp", viewer_id=u.id)] == ["Alpha"]
        assert await port.list_clients(conn, ws_id, viewer_id=uuid.uuid4()) == []
        many = await port.get_clients(conn, ws_id, [uuid.UUID(a["id"]), uuid.UUID(b["id"]), uuid.uuid4()])
        assert sorted(x["name"] for x in many.values()) == ["Alpha", "Bravo"]
        assert await port.get_clients(conn, uuid.uuid4(), [uuid.UUID(a["id"])]) == {}
