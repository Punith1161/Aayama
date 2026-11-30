"""Money: integer-only amounts, currencies, budgets, invoice.paid consumption, permissions and visibility."""

from __future__ import annotations

import uuid
from datetime import date

import pytest

from aayama_api.sdk import fetch_all, fetch_val, publish
from modules.money.backend import domain


def base(ws):
    return f"/api/v1/workspaces/{ws['id']}/money"


def this_month() -> str:
    return date.today().strftime("%Y-%m")


# ------------------------------------------------------------------ pure domain
def test_domain_helpers():
    assert domain.format_minor(45000, "INR") == "₹450.00"
    assert domain.format_minor(-123456, "USD") == "-$1,234.56"
    assert domain.format_minor(500, "JPY") == "¥500"
    assert domain.format_minor(1234, "CHF") == "12.34 CHF"
    assert domain.parse_month("2026-11", date(2020, 1, 5)) == date(2026, 11, 1)
    assert domain.next_month(date(2026, 12, 1)) == date(2027, 1, 1)
    assert domain.months_back(date(2026, 2, 1), 3) == date(2025, 11, 1)
    assert domain.budget_percent(150, 100) == 150
    assert domain.crosses_budget(90, 110, 100) and not domain.crosses_budget(110, 120, 100)
    with pytest.raises(ValueError):
        domain.normalise_currency("XYZ")
    assert domain.normalise_currency("usd") == "USD"


def test_csv_neutralises_formulas():
    out = domain.to_csv([{"occurred_on": date(2026, 11, 2), "kind": "expense", "category": "Food",
                          "note": "=HYPERLINK()", "amount_minor": 45050, "currency": "INR", "id": "x"}])
    assert "-450.50" in out and "'=HYPERLINK()" in out


# ------------------------------------------------------------------ API
async def test_amounts_are_integers_only(api, make_user):
    u = await make_user("money")
    ws = await api.create_workspace(u, "Money Home", modules=["money"])
    for bad in (4.5, "4.5", "450", True, 0, -5, None):
        await api.req("POST", f"{base(ws)}/transactions", u, 422, json={"kind": "expense", "amount_minor": bad})
    tx = await api.req("POST", f"{base(ws)}/transactions", u, 201,
                       json={"kind": "expense", "amount_minor": 45000, "category": "Food", "note": "Lunch"})
    assert tx["amount_minor"] == 45000 and isinstance(tx["amount_minor"], int)
    assert tx["currency"] == "INR"  # workspace default
    await api.req("PATCH", f"{base(ws)}/transactions/{tx['id']}", u, 422, json={"amount_minor": 1.5})


async def test_currency_validation(api, make_user):
    u = await make_user("cur")
    ws = await api.create_workspace(u, "Currencies", modules=["money"])
    for bad in ("RUPEES", "12A", "", "XYZ", 840):
        await api.req("POST", f"{base(ws)}/transactions", u, 422,
                      json={"kind": "income", "amount_minor": 100, "currency": bad})
    tx = await api.req("POST", f"{base(ws)}/transactions", u, 201,
                       json={"kind": "income", "amount_minor": 100, "currency": "usd"})
    assert tx["currency"] == "USD"
    meta = await api.req("GET", f"{base(ws)}/meta", u, 200)
    cash = next(a for a in meta["accounts"] if a["name"] == "Cash")
    assert cash["currency"] == "INR"
    assert {"Food", "Salary"} <= {c["name"] for c in meta["categories"]}
    # an INR account cannot hold a USD transaction
    await api.req("POST", f"{base(ws)}/transactions", u, 422,
                  json={"kind": "expense", "amount_minor": 100, "currency": "USD", "account_id": cash["id"]})


async def test_list_filters_totals_running_and_export(api, make_user):
    u = await make_user("list")
    ws = await api.create_workspace(u, "Ledger", modules=["money"])
    m = this_month()
    for kind, amt, cat in [("income", 500000, "Salary"), ("expense", 45000, "Food"), ("expense", 20000, "Transport")]:
        await api.req("POST", f"{base(ws)}/transactions", u, 201,
                      json={"kind": kind, "amount_minor": amt, "category": cat, "occurred_on": f"{m}-01"})
    page = await api.req("GET", f"{base(ws)}/transactions?month={m}", u, 200)
    assert len(page["items"]) == 3
    t = page["totals"][0]
    assert (t["income_minor"], t["expense_minor"], t["net_minor"]) == (500000, 65000, 435000)
    assert page["items"][0]["running_net_minor"] == 435000
    food = await api.req("GET", f"{base(ws)}/transactions?month={m}&category=Food", u, 200)
    assert [i["category"] for i in food["items"]] == ["Food"]
    p1 = await api.req("GET", f"{base(ws)}/transactions?limit=2", u, 200)
    p2 = await api.req("GET", f"{base(ws)}/transactions?limit=2&cursor={p1['next_cursor']}", u, 200)
    assert len(p2["items"]) == 1 and p2["next_cursor"] is None
    exp = await api.req("GET", f"{base(ws)}/export?month={m}", u, 200)
    assert exp["filename"] == f"money-{m}.csv" and exp["content"].count("\n") == 4
    s = await api.req("GET", f"{base(ws)}/summary?month={m}", u, 200)
    assert s["expense_minor"] == 65000 and s["by_category"][0]["category"] == "Food" and len(s["trend"]) == 6


async def test_etag_and_delete(api, make_user):
    u = await make_user("etag")
    ws = await api.create_workspace(u, "Etags", modules=["money"])
    tx = await api.req("POST", f"{base(ws)}/transactions", u, 201, json={"kind": "expense", "amount_minor": 100})
    r = await api.c.get(f"{base(ws)}/transactions/{tx['id']}", headers=u.headers)
    etag = r.headers["etag"]
    await api.req("PATCH", f"{base(ws)}/transactions/{tx['id']}", u, 200, json={"note": "x"},
                  headers={"If-Match": etag})
    await api.req("PATCH", f"{base(ws)}/transactions/{tx['id']}", u, 412, json={"note": "y"},
                  headers={"If-Match": etag})
    await api.req("DELETE", f"{base(ws)}/transactions/{tx['id']}", u, 204)
    await api.req("GET", f"{base(ws)}/transactions/{tx['id']}", u, 404)


async def test_budget_exceeded_emitted_once(api, make_user, engine):
    u = await make_user("budget")
    ws = await api.create_workspace(u, "Budgets", modules=["money"])
    m = this_month()
    b = await api.req("PUT", f"{base(ws)}/budgets", u, 200, json={"category": "Food", "month": m, "amount_minor": 100000})
    assert b["spent_minor"] == 0 and not b["over"]
    for amt in (60000, 30000):  # 90% — not over yet
        await api.req("POST", f"{base(ws)}/transactions", u, 201,
                      json={"kind": "expense", "amount_minor": amt, "category": "Food", "occurred_on": f"{m}-02"})
    for amt in (20000, 50000):  # crosses, then stays over
        await api.req("POST", f"{base(ws)}/transactions", u, 201,
                      json={"kind": "expense", "amount_minor": amt, "category": "Food", "occurred_on": f"{m}-03"})
    budgets = await api.req("GET", f"{base(ws)}/budgets?month={m}", u, 200)
    assert budgets[0]["over"] and budgets[0]["percent"] == 160 and budgets[0]["spent_minor"] == 160000
    async with engine.begin() as conn:
        rows = await fetch_all(conn, "select payload from core.outbox where workspace_id = :w and type = 'budget.exceeded'",
                               w=uuid.UUID(ws["id"]))
    assert len(rows) == 1 and rows[0]["payload"]["spent_minor"] == 110000
    # same amount again: still once; a different amount re-arms
    await api.req("PUT", f"{base(ws)}/budgets", u, 200, json={"category": "Food", "month": m, "amount_minor": 100000})
    await api.req("PUT", f"{base(ws)}/budgets", u, 200, json={"category": "Food", "month": m, "amount_minor": 150000})
    async with engine.begin() as conn:
        n = await fetch_val(conn, "select count(*) from core.outbox where workspace_id = :w and type = 'budget.exceeded'",
                            w=uuid.UUID(ws["id"]))
    assert n == 2


async def test_invoice_paid_records_income_once(api, make_user, engine, dispatcher):
    u = await make_user("inv")
    ws = await api.create_workspace(u, "Freelance", modules=["money"])
    ws_id = uuid.UUID(ws["id"])
    invoice_id = str(uuid.uuid4())
    payload = {"invoice_id": invoice_id, "number": "INV-007", "client_id": str(uuid.uuid4()), "total_minor": 1250000,
               "currency": "INR", "paid_on": "2026-11-20", "project_id": None}
    async with engine.begin() as conn:
        await publish(conn, "invoice.paid", payload, workspace_id=ws_id, actor_id=u.id)
        await publish(conn, "invoice.paid", payload, workspace_id=ws_id, actor_id=u.id)  # duplicate delivery
    await dispatcher.drain()
    await dispatcher.drain()
    page = await api.req("GET", f"{base(ws)}/transactions?month=2026-11", u, 200)
    income = [t for t in page["items"] if t["source_ref"] == f"invoice:{invoice_id}"]
    assert len(income) == 1
    assert income[0]["kind"] == "income" and income[0]["amount_minor"] == 1250000 and income[0]["category"] == "Invoices"
    assert income[0]["occurred_on"] == "2026-11-20"


async def test_port_is_idempotent(api, make_user, engine):
    from aayama_api.sdk import get_registry

    u = await make_user("port")
    ws = await api.create_workspace(u, "Port", modules=["money"])
    port = get_registry().get_port("money")
    async with engine.begin() as conn:
        a = await port.record_transaction(conn, uuid.UUID(ws["id"]), u.id, "expense", 999, "INR", "Travel",
                                          date.today(), "Taxi", "test:1")
        b = await port.record_transaction(conn, uuid.UUID(ws["id"]), u.id, "expense", 999, "INR", "Travel",
                                          date.today(), "Taxi", "test:1")
    assert a == b


async def test_permissions_visibility_and_guard(api, make_user):
    owner, viewer, outsider, guest = (await make_user("o"), await make_user("v"), await make_user("x"),
                                      await make_user("g"))
    org = await api.create_org(owner, "Money Org")
    ws = await api.create_workspace(owner, "Finance", org_id=org["id"], modules=["money", "projects"])
    for user in (viewer, guest):
        await api.join(user, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                  json={"user_id": str(viewer.id), "role": "viewer"})
    proj = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Secret"})
    await api.req("POST", f"{base(ws)}/transactions", owner, 201,
                  json={"kind": "expense", "amount_minor": 100, "note": "Workspace spend"})
    ptx = await api.req("POST", f"{base(ws)}/transactions", owner, 201,
                        json={"kind": "expense", "amount_minor": 200, "note": "Secret spend", "project_id": proj["id"]})

    # viewer reads workspace rows only, cannot write or manage budgets
    seen = await api.req("GET", f"{base(ws)}/transactions", viewer, 200)
    assert [t["note"] for t in seen["items"]] == ["Workspace spend"]
    await api.req("GET", f"{base(ws)}/transactions/{ptx['id']}", viewer, 404)
    await api.req("POST", f"{base(ws)}/transactions", viewer, 403, json={"kind": "expense", "amount_minor": 1})
    await api.req("PUT", f"{base(ws)}/budgets", viewer, 403, json={"category": "Food", "month": this_month(),
                                                                    "amount_minor": 1})
    # search and links respect visibility
    found = await api.req("GET", "/api/v1/search?q=spend", viewer, 200)
    assert [r["title"] for r in found if r["type"] == "transaction"] == ["Workspace spend"]
    found_owner = await api.req("GET", "/api/v1/search?q=Secret", owner, 200)
    assert any(r["type"] == "transaction" and r["id"] == ptx["id"] for r in found_owner)
    # outsider: 404; module disabled: 404
    await api.req("GET", f"{base(ws)}/transactions", outsider, 404)
    other = await api.create_workspace(owner, "No Money", org_id=org["id"], modules=[])
    r = await api.req("GET", f"{base(other)}/transactions", owner, 404)
    assert r["type"].endswith("module-disabled")


async def test_purge(api, make_user, engine):
    u = await make_user("purge")
    ws = await api.create_workspace(u, "Purge", modules=["money"])
    await api.req("POST", f"{base(ws)}/transactions", u, 201, json={"kind": "expense", "amount_minor": 1})
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/money", u, 200, json={"enabled": False})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/modules/money/purge", u, 204, json={"confirm": "money"})
    async with engine.begin() as conn:
        n = await fetch_val(conn, "select count(*) from money.transactions where workspace_id = :w",
                            w=uuid.UUID(ws["id"]))
    assert n == 0
