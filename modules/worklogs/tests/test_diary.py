"""Work log (diary): CRUD, author-only changes, privacy, project visibility, month summary, day view."""

import json
import uuid

import asyncpg
import pytest


@pytest.fixture
async def team(api, make_user):
    owner, c1, c2, viewer, outsider = [await make_user(n) for n in ("downer", "dc1", "dc2", "dview", "dout")]
    org = await api.create_org(owner, f"Diary Org {uuid.uuid4().hex[:4]}")
    ws = await api.create_workspace(owner, "Diary Office", org_id=org["id"], modules=["projects", "worklogs"])
    base = f"/api/v1/workspaces/{ws['id']}"
    for u in (c1, c2, viewer):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"{base}/members", owner, 201,
                      json={"user_id": str(u.id), "role": "viewer" if u is viewer else "editor"})
    proj = await api.req("POST", f"{base}/projects", owner, 201, json={"name": "Shared work"})
    secret = await api.req("POST", f"{base}/projects", owner, 201, json={"name": "Secret"})
    for u, role in ((c1, "contributor"), (c2, "contributor"), (viewer, "viewer")):
        await api.req("POST", f"{base}/projects/{proj['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    task = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Draft plan", "project_id": proj["id"]})
    hidden = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Hidden", "project_id": secret["id"]})
    return {"ws": ws, "base": base, "owner": owner, "c1": c1, "c2": c2, "viewer": viewer, "outsider": outsider,
            "proj": proj, "secret": secret, "task": task, "hidden": hidden}


async def test_crud_own_entries(api, team):
    base, c1 = team["base"], team["c1"]
    e = await api.req("POST", f"{base}/diary-entries", c1, 201,
                      json={"log_date": "2026-12-01", "body": "  Reviewed the onboarding flow  "})
    assert e["body"] == "Reviewed the onboarding flow" and e["minutes"] is None and e["project_id"] is None
    r = await api.c.get(f"{base}/diary-entries/{e['id']}", headers=c1.headers)
    assert r.status_code == 200
    tag = r.headers["etag"]
    upd = await api.req("PATCH", f"{base}/diary-entries/{e['id']}", c1, 200,
                        json={"minutes": 45, "body": "Reviewed onboarding"}, headers={"If-Match": tag})
    assert upd["minutes"] == 45 and upd["body"] == "Reviewed onboarding"
    await api.req("PATCH", f"{base}/diary-entries/{e['id']}", c1, 412, json={"minutes": 5}, headers={"If-Match": tag})
    cleared = await api.req("PATCH", f"{base}/diary-entries/{e['id']}", c1, 200, json={"minutes": None})
    assert cleared["minutes"] is None
    # validation: empty/blank body, too-long body, minutes out of range, null body
    await api.req("POST", f"{base}/diary-entries", c1, 422, json={"log_date": "2026-12-01", "body": ""})
    await api.req("POST", f"{base}/diary-entries", c1, 422, json={"log_date": "2026-12-01", "body": "   "})
    await api.req("POST", f"{base}/diary-entries", c1, 422, json={"log_date": "2026-12-01", "body": "x" * 10001})
    await api.req("POST", f"{base}/diary-entries", c1, 422, json={"log_date": "2026-12-01", "body": "a", "minutes": 0})
    await api.req("POST", f"{base}/diary-entries", c1, 422, json={"log_date": "2026-12-01", "body": "a", "minutes": 1441})
    await api.req("PATCH", f"{base}/diary-entries/{e['id']}", c1, 422, json={"body": None})
    await api.req("DELETE", f"{base}/diary-entries/{e['id']}", c1, 204)
    await api.req("GET", f"{base}/diary-entries/{e['id']}", c1, 404)


async def test_private_unless_project_linked(api, team):
    base, c1, c2, owner, viewer, proj = (team[k] for k in ("base", "c1", "c2", "owner", "viewer", "proj"))
    private = await api.req("POST", f"{base}/diary-entries", c1, 201, json={"log_date": "2026-12-02", "body": "Mine"})
    shared = await api.req("POST", f"{base}/diary-entries", c1, 201,
                           json={"log_date": "2026-12-02", "body": "Project notes", "project_id": proj["id"]})
    # private entry: invisible to everyone else, even the workspace manager
    for other in (c2, owner, viewer):
        await api.req("GET", f"{base}/diary-entries/{private['id']}", other, 404)
        await api.req("PATCH", f"{base}/diary-entries/{private['id']}", other, 404, json={"body": "x"})
    everyone = await api.req("GET", f"{base}/diary-entries?user=all", c2, 200)
    assert private["id"] not in [i["id"] for i in everyone["items"]]
    assert shared["id"] in [i["id"] for i in everyone["items"]]
    # project-linked entry: project members (and the workspace manager) read it, only the author changes it
    for other in (c2, viewer, owner):
        await api.req("GET", f"{base}/diary-entries/{shared['id']}", other, 200)
    await api.req("PATCH", f"{base}/diary-entries/{shared['id']}", c2, 403, json={"body": "hijack"})
    await api.req("DELETE", f"{base}/diary-entries/{shared['id']}", owner, 403)
    # unlinking it makes it private again
    await api.req("PATCH", f"{base}/diary-entries/{shared['id']}", c1, 200, json={"project_id": None})
    await api.req("GET", f"{base}/diary-entries/{shared['id']}", c2, 404)
    # my own list defaults to me
    mine = await api.req("GET", f"{base}/diary-entries?from=2026-12-02&to=2026-12-02", c1, 200)
    assert {i["id"] for i in mine["items"]} == {private["id"], shared["id"]}
    assert (await api.req("GET", f"{base}/diary-entries?from=2026-12-02&to=2026-12-02", c2, 200))["items"] == []


async def test_project_log_and_task_validation(api, team):
    base, c1, c2, proj, task, hidden, secret = (team[k] for k in ("base", "c1", "c2", "proj", "task", "hidden", "secret"))
    via_task = await api.req("POST", f"{base}/diary-entries", c1, 201,
                             json={"log_date": "2026-12-03", "body": "Outline", "task_id": task["id"], "minutes": 30})
    assert via_task["project_id"] == proj["id"] and via_task["task_title"] == "Draft plan"
    await api.req("POST", f"{base}/diary-entries", c2, 201,
                  json={"log_date": "2026-12-04", "body": "Review", "project_id": proj["id"]})
    await api.req("POST", f"{base}/diary-entries", c2, 201, json={"log_date": "2026-12-04", "body": "Private"})
    log = await api.req("GET", f"{base}/diary-entries?project_id={proj['id']}", c1, 200)
    assert [i["body"] for i in log["items"]] == ["Review", "Outline"]
    # hidden / unknown task, mismatched project, project the user can't see
    await api.req("POST", f"{base}/diary-entries", c1, 422,
                  json={"log_date": "2026-12-03", "body": "x", "task_id": hidden["id"]})
    await api.req("POST", f"{base}/diary-entries", c1, 422,
                  json={"log_date": "2026-12-03", "body": "x", "task_id": str(uuid.uuid4())})
    await api.req("POST", f"{base}/diary-entries", team["owner"], 422,
                  json={"log_date": "2026-12-03", "body": "x", "task_id": task["id"], "project_id": secret["id"]})
    await api.req("POST", f"{base}/diary-entries", c1, 404,
                  json={"log_date": "2026-12-03", "body": "x", "project_id": secret["id"]})
    await api.req("GET", f"{base}/diary-entries?project_id={secret['id']}", c1, 404)


async def test_permissions_and_guard(api, make_user, team):
    base, viewer, proj = team["base"], team["viewer"], team["proj"]
    await api.req("POST", f"{base}/diary-entries", viewer, 403, json={"log_date": "2026-12-01", "body": "x"})
    await api.req("POST", f"{base}/diary-entries", viewer, 403,
                  json={"log_date": "2026-12-01", "body": "x", "project_id": proj["id"]})
    await api.req("GET", f"{base}/diary-entries", viewer, 200)
    await api.req("GET", f"{base}/diary-entries", team["outsider"], 404)
    u = await make_user("nodiary")
    ws = await api.create_workspace(u, "No WL diary", modules=["tasks"])
    r = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/diary-entries", u, 404)
    assert r["type"].endswith("module-disabled")


async def test_month_summary_and_day(api, team):
    base, c1, c2, proj = (team[k] for k in ("base", "c1", "c2", "proj"))
    for d, body, m in (("2026-12-01", "a", 30), ("2026-12-01", "b", None), ("2026-12-15", "c", 60),
                       ("2026-11-30", "outside", 10)):
        await api.req("POST", f"{base}/diary-entries", c1, 201, json={"log_date": d, "body": body, "minutes": m})
    await api.req("POST", f"{base}/diary-entries", c2, 201,
                  json={"log_date": "2026-12-01", "body": "c2 shared", "project_id": proj["id"], "minutes": 15})
    s = await api.req("GET", f"{base}/diary-summary?from=2026-12-01&to=2026-12-31", c1, 200)
    assert s["days"] == [{"date": "2026-12-01", "entries": 2, "minutes": 30},
                         {"date": "2026-12-15", "entries": 1, "minutes": 60}]
    assert s["total_entries"] == 3 and s["total_minutes"] == 90
    ps = await api.req("GET", f"{base}/diary-summary?from=2026-12-01&to=2026-12-31&project_id={proj['id']}", c1, 200)
    assert ps["days"] == [{"date": "2026-12-01", "entries": 1, "minutes": 15}]
    await api.req("GET", f"{base}/diary-summary?from=2026-12-31&to=2026-12-01", c1, 422)
    await api.req("GET", f"{base}/diary-summary?from=2026-01-01&to=2027-12-31", c1, 422)

    # day view: my entries (oldest first) + my timesheet entries for that day
    await api.req("POST", f"{base}/worklogs", c1, 201, json={"work_date": "2026-12-01", "minutes": 90, "note": "deep work"})
    await api.req("POST", f"{base}/worklogs", c2, 201, json={"work_date": "2026-12-01", "minutes": 20})
    day = await api.req("GET", f"{base}/diary-days/2026-12-01", c1, 200)
    assert [e["body"] for e in day["entries"]] == ["a", "b"] and day["entry_minutes"] == 30
    assert [a["note"] for a in day["activity"]] == ["deep work"] and day["activity_minutes"] == 90


async def test_guest_sees_only_project_log_and_rls(api, make_user, team, migrated_dsn):
    base, owner, c1, c2, proj = (team[k] for k in ("base", "owner", "c1", "c2", "proj"))
    guest = await make_user("dguest")
    org_id = team["ws"]["org_id"]
    code = (await api.req("POST", f"/api/v1/organisations/{org_id}/join-codes", owner, 201,
                          json={"default_role": "guest"}))["code"]
    await api.join(guest, code)
    await api.req("POST", f"{base}/projects/{proj['id']}/members", owner, 201,
                  json={"user_id": str(guest.id), "role": "viewer"})
    await api.req("POST", f"{base}/diary-entries", c1, 201, json={"log_date": "2026-12-05", "body": "private"})
    await api.req("POST", f"{base}/diary-entries", c1, 201,
                  json={"log_date": "2026-12-05", "body": "shared", "project_id": proj["id"]})
    log = await api.req("GET", f"{base}/diary-entries?project_id={proj['id']}", guest, 200)
    assert [i["body"] for i in log["items"]] == ["shared"]
    assert (await api.req("GET", f"{base}/diary-entries?user=all", guest, 200))["items"] == log["items"]

    conn = await asyncpg.connect(migrated_dsn)
    try:
        for user, expected in ((c1, ["private", "shared"]), (c2, ["shared"]), (guest, ["shared"])):
            async with conn.transaction():
                await conn.execute("select set_config('request.jwt.claims', $1, true)",
                                   json.dumps({"sub": str(user.id), "role": "authenticated"}))
                await conn.execute("set local role authenticated")
                rows = await conn.fetch("select body from worklogs.diary_entries where workspace_id = $1 order by body",
                                        uuid.UUID(team["ws"]["id"]))
                assert [r["body"] for r in rows] == expected
                await conn.execute("reset role")
    finally:
        await conn.close()
