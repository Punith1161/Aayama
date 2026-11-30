"""Expense tracker: payment method, date-range filters, /money/expenses/stats math and permissions."""

from __future__ import annotations

from datetime import date, timedelta

from modules.money.backend import domain


def base(ws):
    return f"/api/v1/workspaces/{ws['id']}/money"


async def _tx(api, ws, u, **body):
    return await api.req("POST", f"{base(ws)}/transactions", u, 201, json={"kind": "expense", **body})


# ------------------------------------------------------------------ pure domain
def test_aggregate_expenses_pure():
    rows = [
        {"occurred_on": date(2026, 10, 1), "category": "Food", "payment_method": "upi", "amount_minor": 100, "count": 1},
        {"occurred_on": date(2026, 10, 5), "category": "", "payment_method": "cash", "amount_minor": 300, "count": 2},
        {"occurred_on": date(2026, 11, 1), "category": "Food", "payment_method": "upi", "amount_minor": 999, "count": 1},
    ]
    out = domain.aggregate_expenses(rows, date(2026, 10, 1), date(2026, 10, 7))
    assert out["totals"] == {"total_minor": 400, "count": 3, "days": 7, "avg_per_day_minor": 57,
                             "avg_per_expense_minor": 133}
    assert [w["week_start"] for w in out["by_week"]] == [date(2026, 9, 28), date(2026, 10, 5)]
    assert [w["amount_minor"] for w in out["by_week"]] == [100, 300]
    assert out["by_category"][0] == {"category": "Uncategorised", "amount_minor": 300, "count": 2, "percent": 75.0}
    assert domain.change_percent(150, 100) == 50.0 and domain.change_percent(5, 0) is None
    assert domain.week_start(date(2026, 11, 30)) == date(2026, 11, 30)  # a Monday


# ------------------------------------------------------------------ payment method
async def test_payment_method_create_update_filter_export(api, make_user):
    u = await make_user("pm")
    ws = await api.create_workspace(u, "Wallet", modules=["money"])
    plain = await _tx(api, ws, u, amount_minor=1000, category="Food", occurred_on="2026-10-02")
    assert plain["payment_method"] == "other"
    upi = await _tx(api, ws, u, amount_minor=2000, category="Food", occurred_on="2026-10-03", payment_method="upi")
    assert upi["payment_method"] == "upi"
    income = await api.req("POST", f"{base(ws)}/transactions", u, 201,
                           json={"kind": "income", "amount_minor": 5000, "payment_method": "net_banking",
                                 "occurred_on": "2026-10-04"})
    assert income["payment_method"] == "net_banking"
    for bad in ("bitcoin", "", None, 3):
        await api.req("POST", f"{base(ws)}/transactions", u, 422,
                      json={"kind": "expense", "amount_minor": 1, "payment_method": bad})

    updated = await api.req("PATCH", f"{base(ws)}/transactions/{plain['id']}", u, 200,
                            json={"payment_method": "credit_card"})
    assert updated["payment_method"] == "credit_card"
    await api.req("PATCH", f"{base(ws)}/transactions/{plain['id']}", u, 422, json={"payment_method": None})
    await api.req("PATCH", f"{base(ws)}/transactions/{plain['id']}", u, 422, json={"payment_method": "cheque"})
    got = await api.req("GET", f"{base(ws)}/transactions/{plain['id']}", u, 200)
    assert got["payment_method"] == "credit_card"

    only_upi = await api.req("GET", f"{base(ws)}/transactions?payment_method=upi", u, 200)
    assert [t["id"] for t in only_upi["items"]] == [upi["id"]]
    assert only_upi["totals"][0]["expense_minor"] == 2000
    await api.req("GET", f"{base(ws)}/transactions?payment_method=cheque", u, 422)

    exp = await api.req("GET", f"{base(ws)}/export?month=2026-10", u, 200)
    lines = exp["content"].strip().splitlines()
    assert lines[0].endswith(",payment_method") and len(lines) == 4
    assert any(line.endswith(",upi") for line in lines[1:])


# ------------------------------------------------------------------ date range filter
async def test_date_range_filter_and_paging(api, make_user):
    u = await make_user("range")
    ws = await api.create_workspace(u, "Range", modules=["money"])
    for d in ("2026-09-30", "2026-10-01", "2026-10-10", "2026-10-20", "2026-11-01"):
        await _tx(api, ws, u, amount_minor=100, occurred_on=d, note=d)
    page = await api.req("GET", f"{base(ws)}/transactions?from=2026-10-01&to=2026-10-20", u, 200)
    assert [t["occurred_on"] for t in page["items"]] == ["2026-10-20", "2026-10-10", "2026-10-01"]  # inclusive
    assert page["totals"][0]["expense_minor"] == 300
    only_from = await api.req("GET", f"{base(ws)}/transactions?from=2026-10-15", u, 200)
    assert [t["occurred_on"] for t in only_from["items"]] == ["2026-11-01", "2026-10-20"]
    # month and range intersect
    both = await api.req("GET", f"{base(ws)}/transactions?month=2026-10&from=2026-10-05", u, 200)
    assert [t["occurred_on"] for t in both["items"]] == ["2026-10-20", "2026-10-10"]
    await api.req("GET", f"{base(ws)}/transactions?from=2026-10-20&to=2026-10-01", u, 422)
    await api.req("GET", f"{base(ws)}/transactions?from=yesterday", u, 422)
    # cursor paging keeps the range
    p1 = await api.req("GET", f"{base(ws)}/transactions?from=2026-10-01&to=2026-10-31&limit=2", u, 200)
    p2 = await api.req("GET", f"{base(ws)}/transactions?from=2026-10-01&to=2026-10-31&limit=2&cursor={p1['next_cursor']}",
                       u, 200)
    assert [t["occurred_on"] for t in p1["items"] + p2["items"]] == ["2026-10-20", "2026-10-10", "2026-10-01"]
    assert p2["next_cursor"] is None


# ------------------------------------------------------------------ stats
async def test_expense_stats_math(api, make_user):
    u = await make_user("stats")
    ws = await api.create_workspace(u, "Stats", modules=["money"])
    for amt, cat, pm, d in [
        (10000, "Food", "upi", "2026-10-01"), (5000, "Food", "cash", "2026-10-01"),
        (20000, "Transport", "credit_card", "2026-10-06"), (15000, "Food", "upi", "2026-10-14"),
        (99999, "Food", "upi", "2026-10-15"),       # after the range, still in October's trend
        (40000, "Food", "cash", "2026-09-10"),      # previous month
    ]:
        await _tx(api, ws, u, amount_minor=amt, category=cat, payment_method=pm, occurred_on=d)
    await api.req("POST", f"{base(ws)}/transactions", u, 201,
                  json={"kind": "income", "amount_minor": 500000, "occurred_on": "2026-10-03"})
    await _tx(api, ws, u, amount_minor=100, currency="USD", occurred_on="2026-10-02")

    s = await api.req("GET", f"{base(ws)}/expenses/stats?from=2026-10-01&to=2026-10-14", u, 200)
    assert s["currency"] == "INR" and s["date_from"] == "2026-10-01" and s["date_to"] == "2026-10-14"
    assert s["totals"] == {"total_minor": 50000, "count": 4, "days": 14, "avg_per_day_minor": 3571,
                           "avg_per_expense_minor": 12500}
    assert s["other_currency_count"] == 1
    assert len(s["by_day"]) == 14
    assert s["by_day"][0] == {"date": "2026-10-01", "amount_minor": 15000, "count": 2}
    assert s["by_day"][1]["amount_minor"] == 0
    assert [(w["week_start"], w["amount_minor"]) for w in s["by_week"]] == [
        ("2026-09-28", 15000), ("2026-10-05", 20000), ("2026-10-12", 15000)]
    assert [(c["category"], c["amount_minor"], c["percent"]) for c in s["by_category"]] == [
        ("Food", 30000, 60.0), ("Transport", 20000, 40.0)]
    assert s["by_category"][0]["color"] == "#f97316"  # seeded category colour
    assert [(p["payment_method"], p["amount_minor"], p["count"], p["percent"]) for p in s["by_payment_method"]] == [
        ("upi", 25000, 2, 50.0), ("credit_card", 20000, 1, 40.0), ("cash", 5000, 1, 10.0)]

    trend = s["trend"]
    assert [t["month"] for t in trend] == ["2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01",
                                           "2026-10-01"]
    assert trend[-1]["amount_minor"] == 149999 and trend[-2]["amount_minor"] == 40000
    assert trend[-1]["change_percent"] == 275.0 and trend[-2]["change_percent"] is None
    mom = s["month_over_month"]
    assert (mom["month"], mom["previous_month"], mom["amount_minor"], mom["previous_amount_minor"],
            mom["change_minor"], mom["change_percent"]) == ("2026-10-01", "2026-09-01", 149999, 40000, 109999, 275.0)
    twelve = await api.req("GET", f"{base(ws)}/expenses/stats?from=2026-10-01&to=2026-10-14&months=12", u, 200)
    assert len(twelve["trend"]) == 12

    # filters narrow every aggregate
    tr = await api.req("GET", f"{base(ws)}/expenses/stats?from=2026-10-01&to=2026-10-14&category=Transport", u, 200)
    assert tr["totals"]["total_minor"] == 20000 and tr["month_over_month"]["previous_amount_minor"] == 0
    upi = await api.req("GET", f"{base(ws)}/expenses/stats?from=2026-10-01&to=2026-10-14&payment_method=upi", u, 200)
    assert upi["totals"]["total_minor"] == 25000 and [p["payment_method"] for p in upi["by_payment_method"]] == ["upi"]

    # a whole past month
    month = await api.req("GET", f"{base(ws)}/expenses/stats?from=2026-10-01&to=2026-10-31", u, 200)
    assert month["totals"]["total_minor"] == 149999 and month["totals"]["days"] == 31

    for bad in ("from=2026-10-14&to=2026-10-01", "from=2025-01-01&to=2026-10-01", "payment_method=cheque",
                "months=13", "months=3", "from=nope"):
        await api.req("GET", f"{base(ws)}/expenses/stats?{bad}", u, 422)


async def test_expense_stats_snapshot(api, make_user):
    u = await make_user("snap")
    ws = await api.create_workspace(u, "Snapshot", modules=["money"])
    today = date.fromisoformat((await api.req("GET", f"{base(ws)}/meta", u, 200))["today"])
    last_month_first = domain.months_back(today.replace(day=1), 1)
    await _tx(api, ws, u, amount_minor=1000, occurred_on=today.isoformat())
    await _tx(api, ws, u, amount_minor=3000, occurred_on=last_month_first.isoformat())
    s = await api.req("GET", f"{base(ws)}/expenses/stats", u, 200)
    assert s["today"] == today.isoformat() and s["date_from"] == today.replace(day=1).isoformat()
    assert s["date_to"] == today.isoformat()
    snap = s["snapshot"]
    assert snap["today_minor"] == 1000 and snap["month_minor"] == 1000 and snap["month_days"] == today.day
    assert snap["avg_per_day_minor"] == 1000 // today.day
    expected_week = 1000 + (3000 if domain.week_start(today) <= last_month_first else 0)
    assert snap["week_minor"] == expected_week
    assert snap["previous_month_minor"] == 3000 and snap["previous_month_to_date_minor"] == 3000
    assert snap["change_percent"] == -66.7
    assert s["totals"]["total_minor"] == 1000
    # an empty range still returns zero-filled series
    empty = await api.req("GET", f"{base(ws)}/expenses/stats?from=2020-02-01&to=2020-02-29", u, 200)
    assert empty["totals"]["total_minor"] == 0 and len(empty["by_day"]) == 29 and empty["by_category"] == []
    assert empty["month_over_month"]["change_percent"] is None


async def test_expense_permissions_and_visibility(api, make_user):
    owner, viewer, outsider = await make_user("eo"), await make_user("ev"), await make_user("ex")
    org = await api.create_org(owner, "Expense Org")
    ws = await api.create_workspace(owner, "Spend", org_id=org["id"], modules=["money", "projects"])
    await api.join(viewer, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                  json={"user_id": str(viewer.id), "role": "viewer"})
    proj = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Hidden"})
    d = (date.today() - timedelta(days=1)).isoformat()
    visible = await _tx(api, ws, owner, amount_minor=700, occurred_on=d, payment_method="cash")
    await _tx(api, ws, owner, amount_minor=300, occurred_on=d, payment_method="upi", project_id=proj["id"])

    q = f"from={d}&to={d}"
    mine = await api.req("GET", f"{base(ws)}/expenses/stats?{q}", owner, 200)
    assert mine["totals"]["total_minor"] == 1000
    seen = await api.req("GET", f"{base(ws)}/expenses/stats?{q}", viewer, 200)
    assert seen["totals"]["total_minor"] == 700
    assert [p["payment_method"] for p in seen["by_payment_method"]] == ["cash"]
    rows = await api.req("GET", f"{base(ws)}/transactions?{q}&payment_method=upi", viewer, 200)
    assert rows["items"] == []

    # viewer can read but not write; outsider and disabled module are 404
    await api.req("POST", f"{base(ws)}/transactions", viewer, 403,
                  json={"kind": "expense", "amount_minor": 1, "payment_method": "cash"})
    await api.req("PATCH", f"{base(ws)}/transactions/{visible['id']}", viewer, 403, json={"payment_method": "upi"})
    await api.req("DELETE", f"{base(ws)}/transactions/{visible['id']}", viewer, 403)
    await api.req("GET", f"{base(ws)}/expenses/stats", outsider, 404)
    other = await api.create_workspace(owner, "No Money", org_id=org["id"], modules=[])
    await api.req("GET", f"{base(other)}/expenses/stats", owner, 404)
