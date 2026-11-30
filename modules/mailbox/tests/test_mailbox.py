"""Mailbox: rule categorisation, private-by-default visibility, project linking, permissions, guard."""

from modules.mailbox.backend.domain import categorise, public_payload, valid_address


def test_domain_rules():
    rules = [{"field": "from", "contains": "@bank.com", "category": "important"},
             {"field": "subject", "contains": "invoice", "category": "follow_up"}]
    assert categorise(rules, {"from_address": "Alerts <alerts@BANK.com>", "subject": "Invoice"}) == "important"
    assert categorise(rules, {"from_address": "x@y.com", "subject": "Your INVOICE #4"}) == "follow_up"
    assert categorise(rules, {"from_address": "x@y.com", "subject": "hi", "body_text": "invoice"}) == "inbox"
    assert valid_address("a@b.co") and valid_address("Asha <a@b.co>") and not valid_address("nope")
    assert "title" not in public_payload("1", subject="Secret", project_id=None)
    assert public_payload("1", subject="Shared", project_id="p")["title"] == "Shared"


async def _office(api, make_user):
    owner, alice, bob, viewer = (await make_user("own"), await make_user("alice"), await make_user("bob"),
                                 await make_user("vw"))
    org = await api.create_org(owner, "Mail Org")
    ws = await api.create_workspace(owner, "Mail Office", org_id=org["id"], modules=["projects", "mailbox"])
    for u, role in ((alice, "editor"), (bob, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    return owner, alice, bob, viewer, ws


def _msg(**kw):
    return {"from_address": "client@acme.com", "to_addresses": ["me@example.com"], "subject": "Hello",
            "body_text": "Body", **kw}


async def test_rule_categorisation_on_create(api, make_user, dispatcher):
    _, alice, bob, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    await api.req("POST", f"{base}/rules", alice, 201, json={"field": "from", "contains": "acme.com",
                                                              "category": "important", "position": 1})
    await api.req("POST", f"{base}/rules", alice, 201, json={"field": "body", "contains": "urgent",
                                                              "category": "follow_up", "position": 0})
    m1 = await api.req("POST", f"{base}/messages", alice, 201, json=_msg())
    assert m1["category"] == "important"
    m2 = await api.req("POST", f"{base}/messages", alice, 201, json=_msg(body_text="This is URGENT"))
    assert m2["category"] == "follow_up"                     # lower position wins
    m3 = await api.req("POST", f"{base}/messages", alice, 201, json=_msg(from_address="x@other.org"))
    assert m3["category"] == "inbox"
    m4 = await api.req("POST", f"{base}/messages", alice, 201, json=_msg(category="later"))
    assert m4["category"] == "later"                         # explicit category skips rules
    await api.req("POST", f"{base}/messages", alice, 422, json=_msg(from_address="not an address"))

    counts = await api.req("GET", f"{base}/counts", alice, 200)
    by = {c["category"]: c for c in counts["categories"]}
    assert by["important"]["total"] == 1 and by["follow_up"]["unread"] == 1 and counts["unread"] == 4

    moved = await api.req("PATCH", f"{base}/messages/{m3['id']}", alice, 200, json={"category": "archived",
                                                                                     "is_read": True})
    assert moved["category"] == "archived" and moved["is_read"]
    assert (await api.req("GET", f"{base}/counts", alice, 200))["unread"] == 3
    unread = await api.req("GET", f"{base}/messages", alice, 200, params={"unread": "true", "limit": 5})
    assert m3["id"] not in [m["id"] for m in unread["items"]]

    await dispatcher.drain()
    tl = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", alice, 200)
    types = [e["event_type"] for e in tl["items"]]
    assert "mail.logged@1" in types and "mail.categorised@1" in types
    assert any("Hello" in e["summary"] for e in tl["items"])       # the owner sees their own private entries
    tl_bob = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", bob, 200)
    assert not any("Hello" in e["summary"] for e in tl_bob["items"])  # other members never do


async def test_private_by_default_then_project_members_can_read(api, make_user, dispatcher):
    owner, alice, bob, viewer, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    m = await api.req("POST", f"{base}/messages", alice, 201, json=_msg(subject="Contract draft"))
    # another workspace member (and even the workspace manager) cannot read my unlinked message
    for other in (bob, owner):
        await api.req("GET", f"{base}/messages/{m['id']}", other, 404)
        assert m["id"] not in [x["id"] for x in (await api.req("GET", f"{base}/messages", other, 200))["items"]]
        found = await api.req("GET", "/api/v1/search", other, 200, params={"q": "contract", "workspace_id": ws["id"]})
        assert not any(f["type"] == "mail" for f in found)

    project = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Deal"})
    pbase = f"/api/v1/workspaces/{ws['id']}/projects/{project['id']}/members"
    # alice can't link to a project she isn't a contributor of
    await api.req("PATCH", f"{base}/messages/{m['id']}", alice, 404, json={"project_id": project["id"]})
    await api.req("POST", pbase, owner, 201, json={"user_id": str(alice.id), "role": "contributor"})
    await api.req("POST", pbase, owner, 201, json={"user_id": str(bob.id), "role": "viewer"})
    linked = await api.req("PATCH", f"{base}/messages/{m['id']}", alice, 200, json={"project_id": project["id"]})
    assert linked["project_id"] == project["id"] and linked["project_name"] == "Deal"

    got = await api.req("GET", f"{base}/messages/{m['id']}", bob, 200)
    assert got["subject"] == "Contract draft" and got["is_mine"] is False
    in_project = await api.req("GET", f"{base}/messages", bob, 200, params={"project_id": project["id"]})
    assert [x["id"] for x in in_project["items"]] == [m["id"]]
    found = await api.req("GET", "/api/v1/search", bob, 200, params={"q": "contract", "workspace_id": ws["id"]})
    assert any(f["type"] == "mail" and f["id"] == m["id"] for f in found)
    # readers can't change someone else's message; non-members still can't see it
    await api.req("PATCH", f"{base}/messages/{m['id']}", bob, 403, json={"category": "later"})
    await api.req("DELETE", f"{base}/messages/{m['id']}", bob, 403)
    await api.req("GET", f"{base}/messages/{m['id']}", viewer, 404)

    # unlinking makes it private again
    await api.req("PATCH", f"{base}/messages/{m['id']}", alice, 200, json={"project_id": None})
    await api.req("GET", f"{base}/messages/{m['id']}", bob, 404)
    await api.req("DELETE", f"{base}/messages/{m['id']}", alice, 204)


async def test_permissions_guard_and_accounts(api, make_user):
    owner, alice, _, viewer, ws = await _office(api, make_user)
    outsider = await make_user("out")
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    await api.req("POST", f"{base}/messages", viewer, 403, json=_msg())
    await api.req("POST", f"{base}/rules", viewer, 403, json={"field": "from", "contains": "x", "category": "later"})
    assert (await api.req("GET", f"{base}/messages", viewer, 200))["items"] == []
    await api.req("GET", f"{base}/messages", outsider, 404)

    acct = await api.req("POST", f"{base}/accounts", alice, 201, json={"label": "Work", "address": "alice@work.com"})
    await api.req("POST", f"{base}/accounts", alice, 409, json={"label": "Again", "address": "ALICE@work.com"})
    m = await api.req("POST", f"{base}/messages", alice, 201, json=_msg(account_id=acct["id"]))
    assert m["account_id"] == acct["id"]
    await api.req("POST", f"{base}/messages", owner, 404, json=_msg(account_id=acct["id"]))  # not owner's account
    assert await api.req("GET", f"{base}/accounts", owner, 200) == []

    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/mailbox", owner, 200, json={"enabled": False})
    r = await api.req("GET", f"{base}/messages", alice, 404)
    assert r["type"].endswith("module-disabled")
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/modules/mailbox/purge", owner, 204,
                  json={"confirm": "mailbox"})
