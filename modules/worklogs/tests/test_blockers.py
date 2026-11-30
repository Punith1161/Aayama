"""Project blockers: pure day counting, CRUD, resolve/re-open, permissions and the summary."""

import uuid
from datetime import date, timedelta

import pytest

from modules.worklogs.backend import domain

D = date(2026, 12, 10)


def test_blocked_days_counts_both_ends():
    assert domain.blocked_days(D, D, D) == 1
    assert domain.blocked_days(D, D + timedelta(days=2), D) == 3          # "no data for 3 days"
    assert domain.blocked_days(D, None, D + timedelta(days=4)) == 5       # open: runs to today
    assert domain.blocked_days(D + timedelta(days=3), None, D) == 0       # starts in the future


def test_paused_days_merges_overlaps_and_adjacent():
    d = lambda n: D + timedelta(days=n)  # noqa: E731
    assert domain.paused_days([], d(0)) == 0
    assert domain.paused_days([(d(0), d(2)), (d(1), d(4))], d(9)) == 5     # overlap counted once
    assert domain.paused_days([(d(0), d(1)), (d(2), d(3))], d(9)) == 4     # touching ranges
    assert domain.paused_days([(d(0), d(1)), (d(5), d(5))], d(9)) == 3     # gap kept
    assert domain.paused_days([(d(0), None)], d(3)) == 4


@pytest.fixture
async def team(api, make_user):
    owner, c1, c2, viewer = [await make_user(n) for n in ("bowner", "bc1", "bc2", "bview")]
    org = await api.create_org(owner, f"Blockers Org {uuid.uuid4().hex[:4]}")
    ws = await api.create_workspace(owner, "Blockers Office", org_id=org["id"], modules=["projects", "worklogs"])
    base = f"/api/v1/workspaces/{ws['id']}"
    for u in (c1, c2, viewer):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"{base}/members", owner, 201,
                      json={"user_id": str(u.id), "role": "viewer" if u is viewer else "editor"})
    proj = await api.req("POST", f"{base}/projects", owner, 201, json={"name": "Client portal"})
    for u, role in ((c1, "contributor"), (c2, "contributor"), (viewer, "viewer")):
        await api.req("POST", f"{base}/projects/{proj['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    return {"base": base, "owner": owner, "c1": c1, "c2": c2, "viewer": viewer, "proj": proj}


async def test_raise_resolve_reopen(api, team):
    base, c1, proj = team["base"], team["c1"], team["proj"]
    b = await api.req("POST", f"{base}/blockers", c1, 201, json={
        "project_id": proj["id"], "title": "  Client has not sent the data  ", "category": "client",
        "started_on": "2026-12-01", "details": "Waiting on the product catalogue"})
    assert b["title"] == "Client has not sent the data" and b["status"] == "open" and b["pauses_work"] is True
    assert b["resolved_on"] is None and b["days"] >= 1 and b["raised_by"]["id"] == str(c1.id)

    r = await api.c.get(f"{base}/blockers/{b['id']}", headers=c1.headers)
    tag = r.headers["etag"]
    done = await api.req("PATCH", f"{base}/blockers/{b['id']}", c1, 200,
                         json={"resolved_on": "2026-12-03"}, headers={"If-Match": tag})
    assert done["status"] == "resolved" and done["days"] == 3 and done["resolved_by"]["id"] == str(c1.id)
    await api.req("PATCH", f"{base}/blockers/{b['id']}", c1, 412, json={"title": "x"}, headers={"If-Match": tag})
    reopened = await api.req("PATCH", f"{base}/blockers/{b['id']}", c1, 200, json={"resolved_on": None})
    assert reopened["status"] == "open" and reopened["resolved_by"] is None
    await api.req("DELETE", f"{base}/blockers/{b['id']}", c1, 204)
    await api.req("GET", f"{base}/blockers/{b['id']}", c1, 404)


async def test_validation(api, team):
    base, c1, proj = team["base"], team["c1"], team["proj"]
    ok = {"project_id": proj["id"], "title": "Waiting", "started_on": "2026-12-05"}
    await api.req("POST", f"{base}/blockers", c1, 422, json={**ok, "title": ""})
    await api.req("POST", f"{base}/blockers", c1, 422, json={**ok, "title": "   "})
    await api.req("POST", f"{base}/blockers", c1, 422, json={**ok, "category": "weather"})
    await api.req("POST", f"{base}/blockers", c1, 422, json={**ok, "resolved_on": "2026-12-04"})
    await api.req("POST", f"{base}/blockers", c1, 404, json={**ok, "project_id": str(uuid.uuid4())})
    b = await api.req("POST", f"{base}/blockers", c1, 201, json=ok)
    await api.req("PATCH", f"{base}/blockers/{b['id']}", c1, 422, json={"resolved_on": "2026-12-01"})
    await api.req("PATCH", f"{base}/blockers/{b['id']}", c1, 422, json={"title": None})


async def test_permissions(api, team):
    base, owner, c1, c2, viewer, proj = (team[k] for k in ("base", "owner", "c1", "c2", "viewer", "proj"))
    body = {"project_id": proj["id"], "title": "Vendor delay", "category": "vendor", "started_on": "2026-12-02"}
    await api.req("POST", f"{base}/blockers", viewer, 403, json=body)
    b = await api.req("POST", f"{base}/blockers", c1, 201, json=body)
    # everyone on the project can read it
    assert (await api.req("GET", f"{base}/blockers?project_id={proj['id']}", viewer, 200))["items"][0]["id"] == b["id"]
    # another contributor cannot edit or delete it; the author and the project lead can
    await api.req("PATCH", f"{base}/blockers/{b['id']}", c2, 403, json={"title": "Hijack"})
    await api.req("DELETE", f"{base}/blockers/{b['id']}", c2, 403)
    await api.req("PATCH", f"{base}/blockers/{b['id']}", owner, 200, json={"resolved_on": "2026-12-04"})
    await api.req("DELETE", f"{base}/blockers/{b['id']}", owner, 204)


async def test_summary(api, team):
    base, c1, proj = team["base"], team["c1"], team["proj"]
    mk = lambda **kw: api.req("POST", f"{base}/blockers", c1, 201,  # noqa: E731
                              json={"project_id": proj["id"], "title": "T", **kw})
    await mk(started_on="2026-11-01", resolved_on="2026-11-03")                              # 3 days
    await mk(started_on="2026-11-02", resolved_on="2026-11-05", category="client")           # overlaps -> 5 distinct
    await mk(started_on="2026-11-10", resolved_on="2026-11-10", pauses_work=False)           # does not pause
    open_one = await mk(started_on=(date.today() - timedelta(days=2)).isoformat())           # open, 3 days
    out = await api.req("GET", f"{base}/blockers?project_id={proj['id']}", c1, 200)
    s = out["summary"]
    assert s["open"] == 1 and s["resolved"] == 3
    assert s["paused_days"] == 5 + 3 and s["open_paused_days"] == 3 and s["longest_days"] == 4
    assert out["items"][0]["id"] == open_one["id"]                                           # newest first
