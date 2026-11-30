"""Invoices: numbering, money rounding, status machine, ClientsPort validation, overdue job, events, permissions."""

import asyncio
import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest

from aayama_api.core import db
from aayama_api.core.registry import get_registry
from modules.invoices.backend import domain

TODAY = date.today()


def base(ws):
    return f"/api/v1/workspaces/{ws['id']}/invoices"


async def setup_ws(api, user, name="Inv", **kw):
    ws = await api.create_workspace(user, name, modules=["clients", "invoices", "projects"], **kw)
    client = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/clients", user, 201,
                           json={"name": "Acme", "currency": "INR", "payment_terms_days": 30})
    return ws, client


ITEMS = [{"description": "Design", "quantity": "1.5", "unit_price_minor": 333, "tax_rate_bp": 1800},
         {"description": "Hosting", "quantity": 2, "unit_price_minor": 1000, "tax_rate_bp": 0}]


async def outbox(engine, ws, type_):
    async with engine.begin() as conn:
        return await db.fetch_all(conn, "select payload, actor_id from core.outbox where workspace_id = :w and type = :t "
                                        "order by occurred_at", w=uuid.UUID(ws["id"]), t=type_)


# ------------------------------------------------------------------ pure domain
def test_line_rounding_half_up():
    assert domain.line_total("1.5", 333) == 500            # 499.5 → 500
    assert domain.line_total("0.333", 100) == 33           # 33.3 → 33
    assert domain.line_total("2.5", 1) == 3                # 2.5 → 3 (half-up, not banker's)
    assert domain.line_total("0.001", 499) == 0            # 0.499 → 0
    assert domain.line_total("0.001", 500) == 1            # 0.5 → 1
    assert domain.line_tax(199, 1800) == 36                # 35.82 → 36
    assert domain.line_tax(25, 1000) == 3                  # 2.5 → 3
    assert domain.line_tax(1000, 0) == 0
    with pytest.raises(ValueError):
        domain.normalise_quantity("1.0001")
    lines, totals = domain.compute_lines(ITEMS)
    assert [ln.line_total_minor for ln in lines] == [500, 2000]
    assert (totals.subtotal_minor, totals.tax_minor, totals.total_minor) == (2500, 90, 2590)
    assert isinstance(lines[0].quantity, Decimal)


def test_transitions_and_formatting():
    assert domain.can_transition("draft", "sent") and domain.can_transition("draft", "void")
    assert domain.can_transition("sent", "overdue") and domain.can_transition("overdue", "paid")
    assert not domain.can_transition("draft", "paid") and not domain.can_transition("paid", "void")
    assert not domain.can_transition("void", "sent") and not domain.can_transition("overdue", "sent")
    assert domain.format_number(2026, 7) == "INV-2026-0007"
    assert domain.default_due_date(date(2026, 1, 20), 15) == date(2026, 2, 4)
    assert domain.format_amount(123450, "INR") == "INR 1,234.50" and domain.format_amount(500, "JPY") == "JPY 500"


# ------------------------------------------------------------------ API
async def test_numbers_sequential_and_unique_per_workspace(api, make_user):
    u = await make_user("num")
    ws, client = await setup_ws(api, u, "Numbers")
    other, other_client = await setup_ws(api, u, "Numbers 2")
    body = {"client_id": client["id"], "issue_date": "2026-03-01"}
    first = [await api.req("POST", base(ws), u, 201, json=body) for _ in range(2)]
    rest = await asyncio.gather(*[api.req("POST", base(ws), u, 201, json=body) for _ in range(5)])
    numbers = sorted(i["number"] for i in [*first, *rest])
    assert numbers == [f"INV-2026-{n:04d}" for n in range(1, 8)]
    assert first[0]["number"] == "INV-2026-0001" and first[1]["number"] == "INV-2026-0002"
    o = await api.req("POST", base(other), u, 201, json={"client_id": other_client["id"], "issue_date": "2026-03-01"})
    assert o["number"] == "INV-2026-0001"
    nxt = await api.req("POST", base(ws), u, 201, json={**body, "issue_date": "2027-01-02"})
    assert nxt["number"] == "INV-2027-0001"


async def test_create_defaults_totals_edit_and_lifecycle(api, make_user, engine, dispatcher):
    u = await make_user("life")
    ws, client = await setup_ws(api, u, "Lifecycle")
    inv = await api.req("POST", base(ws), u, 201, json={
        "client_id": client["id"], "issue_date": "2026-05-10", "items": ITEMS, "notes": "Thanks!",
        # client-sent totals are not accepted at all
    })
    assert inv["status"] == "draft" and inv["currency"] == "INR" and inv["due_date"] == "2026-06-09"
    assert (inv["subtotal_minor"], inv["tax_minor"], inv["total_minor"]) == (2500, 90, 2590)
    assert [i["line_total_minor"] for i in inv["items"]] == [500, 2000] and inv["client"]["name"] == "Acme"
    assert inv["allowed_transitions"] == ["sent", "void"]
    await api.req("POST", base(ws), u, 422, json={"client_id": client["id"], "total_minor": 1})

    # detail by number and by id; ETag
    url = f"{base(ws)}/{inv['number']}"
    r = await api.c.get(url, headers=u.headers)
    assert r.status_code == 200 and r.json()["id"] == inv["id"]
    await api.req("GET", f"{base(ws)}/{inv['id']}", u, 200)
    await api.req("PATCH", url, u, 412, json={"notes": "x"}, headers={"If-Match": 'W/"old"'})

    # edit draft: reorder/remove items → totals recomputed
    upd = await api.req("PATCH", url, u, 200, headers={"If-Match": r.headers["etag"]},
                        json={"items": [ITEMS[1], {**ITEMS[0], "quantity": "1"}], "due_date": "2026-05-20"})
    assert [i["description"] for i in upd["items"]] == ["Hosting", "Design"]
    assert (upd["subtotal_minor"], upd["tax_minor"], upd["total_minor"]) == (2333, 60, 2393)
    await api.req("PATCH", url, u, 422, json={"due_date": "2026-01-01"})       # before issue date

    await api.req("POST", f"{url}/mark-paid", u, 409)                          # draft → paid is illegal
    sent = await api.req("POST", f"{url}/send", u, 200)
    assert sent["status"] == "sent" and sent["sent_at"]
    await api.req("PATCH", url, u, 409, json={"notes": "too late"})            # cannot edit a sent invoice
    await api.req("DELETE", url, u, 409)
    await api.req("POST", f"{url}/send", u, 409)
    paid = await api.req("POST", f"{url}/mark-paid", u, 200, json={"paid_on": "2026-05-25"})
    assert paid["status"] == "paid" and paid["paid_on"] == "2026-05-25"
    await api.req("POST", f"{url}/void", u, 409)

    created = await outbox(engine, ws, "invoice.created")
    assert created[0]["payload"] == {"invoice_id": inv["id"], "number": inv["number"], "client_id": client["id"],
                                     "total_minor": 2590, "currency": "INR", "project_id": None,
                                     "path": f"invoices/{inv['number']}"}
    assert (await outbox(engine, ws, "invoice.sent"))[0]["payload"]["total_minor"] == 2393
    paid_ev = await outbox(engine, ws, "invoice.paid")
    assert len(paid_ev) == 1
    assert set(paid_ev[0]["payload"]) == {"invoice_id", "number", "client_id", "total_minor", "currency", "paid_on",
                                          "project_id"}
    assert paid_ev[0]["payload"] == {"invoice_id": inv["id"], "number": inv["number"], "client_id": client["id"],
                                     "total_minor": 2393, "currency": "INR", "paid_on": "2026-05-25",
                                     "project_id": None}

    await dispatcher.drain()
    tl = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline?entity_type=invoice&entity_id={inv['id']}", u, 200)
    assert any(inv["number"] in e["summary"] for e in tl["items"])


async def test_void_delete_and_send_requires_items(api, make_user, engine):
    u = await make_user("void")
    ws, client = await setup_ws(api, u, "Void")
    empty = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"]})
    await api.req("POST", f"{base(ws)}/{empty['number']}/send", u, 409)
    await api.req("DELETE", f"{base(ws)}/{empty['number']}", u, 204)
    await api.req("GET", f"{base(ws)}/{empty['number']}", u, 404)
    inv = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"], "items": ITEMS})
    voided = await api.req("POST", f"{base(ws)}/{inv['number']}/void", u, 200)
    assert voided["status"] == "void" and voided["voided_at"]
    assert len(await outbox(engine, ws, "invoice.voided")) == 1


async def test_client_validation_via_port(api, make_user):
    u = await make_user("val")
    ws, client = await setup_ws(api, u, "Validation")
    await api.req("POST", base(ws), u, 422, json={"client_id": str(uuid.uuid4())})
    other, other_client = await setup_ws(api, u, "Other")
    await api.req("POST", base(ws), u, 422, json={"client_id": other_client["id"]})   # another workspace's client
    await api.req("POST", base(ws), u, 422, json={"client_id": client["id"], "project_id": str(uuid.uuid4())})
    await api.req("POST", base(ws), u, 422, json={"client_id": client["id"], "items": [
        {"description": "x", "quantity": "1.0001", "unit_price_minor": 1}]})
    await api.req("POST", base(ws), u, 422, json={"client_id": client["id"], "items": [
        {"description": "x", "quantity": 1, "unit_price_minor": 1.5}]})
    inv = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"], "currency": "usd"})
    assert inv["currency"] == "USD"
    await api.req("PATCH", f"{base(ws)}/{inv['number']}", u, 422, json={"client_id": str(uuid.uuid4())})
    opts = await api.req("GET", f"{base(ws)}/client-options", u, 200)
    assert [o["name"] for o in opts] == ["Acme"] and opts[0]["payment_terms_days"] == 30


async def test_overdue_job_flips_once_and_emits_one_event_each(api, make_user, engine):
    u = await make_user("job")
    ws, client = await setup_ws(api, u, "Overdue")
    past = (TODAY - timedelta(days=40)).isoformat()
    due_past = (TODAY - timedelta(days=5)).isoformat()
    a = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"], "issue_date": past,
                                                      "due_date": due_past, "items": ITEMS})
    b = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"], "issue_date": past,
                                                      "due_date": due_past, "items": ITEMS})
    future = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"], "items": ITEMS,
                                                           "due_date": (TODAY + timedelta(days=5)).isoformat()})
    draft = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"], "issue_date": past,
                                                          "due_date": due_past, "items": ITEMS})
    for inv in (a, b, future):
        await api.req("POST", f"{base(ws)}/{inv['number']}/send", u, 200)

    # a workspace with Invoices disabled is left alone
    off, off_client = await setup_ws(api, u, "Disabled")
    c = await api.req("POST", base(off), u, 201, json={"client_id": off_client["id"], "issue_date": past,
                                                       "due_date": due_past, "items": ITEMS})
    await api.req("POST", f"{base(off)}/{c['number']}/send", u, 200)
    await api.req("PUT", f"/api/v1/workspaces/{off['id']}/modules/invoices", u, 200, json={"enabled": False})

    job = get_registry().modules["invoices"].backend.jobs["invoices.mark_overdue"]
    assert job.every_minutes == 60
    async with engine.begin() as conn:
        n1 = await job.handler(conn)
    async with engine.begin() as conn:
        n2 = await job.handler(conn)
    assert n1 >= 2 and n2 == 0

    statuses = {i["number"]: i["status"] for i in (await api.req("GET", base(ws), u, 200))["items"]}
    assert statuses[a["number"]] == "overdue" and statuses[b["number"]] == "overdue"
    assert statuses[future["number"]] == "sent" and statuses[draft["number"]] == "draft"
    events = await outbox(engine, ws, "invoice.overdue")
    assert sorted(e["payload"]["number"] for e in events) == sorted([a["number"], b["number"]])
    assert all(e["actor_id"] is None and e["payload"]["path"].startswith("invoices/") for e in events)
    assert await outbox(engine, off, "invoice.overdue") == []

    s = await api.req("GET", f"{base(ws)}/summary", u, 200)
    assert s["totals"] == [{"currency": "INR", "outstanding_minor": 3 * 2590, "outstanding_count": 3,
                            "overdue_minor": 2 * 2590, "overdue_count": 2}]
    assert sorted(i["number"] for i in s["attention"]) == sorted([a["number"], b["number"]])
    filtered = await api.req("GET", f"{base(ws)}?status=overdue", u, 200)
    assert len(filtered["items"]) == 2
    paid = await api.req("POST", f"{base(ws)}/{a['number']}/mark-paid", u, 200)   # overdue → paid
    assert paid["paid_on"]


async def test_permissions_guard_and_project_visibility(api, make_user, engine):
    owner, editor, viewer, guest, outsider = (await make_user("own"), await make_user("ed"), await make_user("vw"),
                                              await make_user("gst"), await make_user("out"))
    org = await api.create_org(owner, f"Inv Org {uuid.uuid4().hex[:4]}")
    ws, client = await setup_ws(api, owner, "Inv Office", org_id=org["id"])
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201, json={"user_id": str(u.id), "role": role})
    gcode = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", owner, 201,
                           json={"default_role": "guest"}))["code"]
    await api.join(guest, gcode)
    proj = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Secret"})
    open_proj = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Shared"})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects/{open_proj['id']}/members", owner, 201,
                  json={"user_id": str(guest.id), "role": "viewer"})

    plain = await api.req("POST", base(ws), editor, 201, json={"client_id": client["id"], "items": ITEMS})
    secret = await api.req("POST", base(ws), owner, 201, json={"client_id": client["id"], "project_id": proj["id"],
                                                               "items": ITEMS})
    shared = await api.req("POST", base(ws), owner, 201, json={"client_id": client["id"],
                                                               "project_id": open_proj["id"], "items": ITEMS})
    assert (await outbox(engine, ws, "invoice.created"))[-1]["payload"]["project_id"] == open_proj["id"]

    await api.req("GET", base(ws), viewer, 200)
    await api.req("POST", base(ws), viewer, 403, json={"client_id": client["id"]})
    await api.req("PATCH", f"{base(ws)}/{plain['number']}", viewer, 403, json={"notes": "x"})
    await api.req("POST", f"{base(ws)}/{plain['number']}/send", viewer, 403)
    await api.req("DELETE", f"{base(ws)}/{plain['number']}", viewer, 403)
    await api.req("GET", f"{base(ws)}/{secret['number']}", viewer, 404)        # not a member of the project
    assert secret["number"] not in str(await api.req("GET", base(ws), viewer, 200))
    await api.req("GET", f"{base(ws)}/{secret['number']}", owner, 200)

    await api.req("GET", f"{base(ws)}/{shared['number']}", guest, 200)          # guest sees their project's invoice
    await api.req("GET", f"{base(ws)}/{plain['number']}", guest, 404)
    await api.req("GET", f"{base(ws)}?project_id={open_proj['id']}", guest, 200)

    await api.req("POST", f"{base(ws)}/{plain['number']}/send", editor, 200)
    await api.req("POST", f"{base(ws)}/{plain['number']}/mark-paid", editor, 200)

    await api.req("GET", base(ws), outsider, 404)
    off = await api.create_workspace(owner, "No invoices", modules=["clients"])
    r = await api.req("GET", base(off), owner, 404)
    assert r["type"].endswith("module-disabled")


async def test_linkable_search_and_purge(api, make_user):
    u, other = await make_user("lnk"), await make_user("oth")
    ws, client = await setup_ws(api, u, "Links")
    inv = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"], "notes": "Quarterly retainer"})
    proj = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", u, 201, json={"name": "Retainer"})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/links", u, 201, json={
        "source_type": "invoice", "source_id": inv["id"], "target_type": "project", "target_id": proj["id"]})
    links = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/links?entity_type=project&entity_id={proj['id']}", u, 200)
    assert [(x["entity"]["type"], x["entity"]["title"], x["entity"]["path"]) for x in links] == [
        ("invoice", inv["number"], f"invoices/{inv['number']}")]
    assert inv["number"] in str(await api.req("GET", "/api/v1/search?q=retainer", u, 200))
    assert inv["number"] in str(await api.req("GET", f"/api/v1/search?q={inv['number']}", u, 200))
    assert inv["number"] not in str(await api.req("GET", "/api/v1/search?q=retainer", other, 200))

    mods = f"/api/v1/workspaces/{ws['id']}/modules"
    await api.req("PUT", f"{mods}/invoices", u, 200, json={"enabled": False})
    await api.req("POST", f"{mods}/invoices/purge", u, 204, json={"confirm": "invoices"})
    await api.req("PUT", f"{mods}/invoices", u, 200, json={"enabled": True})
    assert (await api.req("GET", base(ws), u, 200))["items"] == []
    again = await api.req("POST", base(ws), u, 201, json={"client_id": client["id"]})
    assert again["number"].endswith("-0001")                                  # counters purged too
