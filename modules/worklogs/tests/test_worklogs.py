"""Worklogs: task validation through the Tasks port, own-vs-others permissions, totals, events."""

import uuid
from datetime import date

import pytest

from aayama_api.sdk import get_registry
from modules.worklogs.backend.domain import format_minutes, log_title, timesheet_path, week_start


def test_domain_helpers():
    assert week_start(date(2026, 12, 3)) == date(2026, 11, 30)
    assert format_minutes(90) == "1h 30m" and format_minutes(45) == "45m" and format_minutes(120) == "2h"
    assert log_title(90, "Write spec", "") == "1h 30m on Write spec"
    assert timesheet_path(date(2026, 12, 3)) == "time?week=2026-11-30"


@pytest.fixture
async def team(api, make_user):
    owner, lead, c1, c2, viewer, outsider = [await make_user(n) for n in ("own", "lead", "c1", "c2", "view", "out")]
    org = await api.create_org(owner, f"WL Org {uuid.uuid4().hex[:4]}")
    ws = await api.create_workspace(owner, "Time Office", org_id=org["id"], modules=["projects", "worklogs"])
    base = f"/api/v1/workspaces/{ws['id']}"
    for u in (lead, c1, c2, viewer):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"{base}/members", owner, 201,
                      json={"user_id": str(u.id), "role": "viewer" if u is viewer else "editor"})
    proj = await api.req("POST", f"{base}/projects", owner, 201, json={"name": "Billable work"})
    secret = await api.req("POST", f"{base}/projects", owner, 201, json={"name": "Hidden"})
    for u, role in ((lead, "lead"), (c1, "contributor"), (c2, "contributor"), (viewer, "viewer")):
        await api.req("POST", f"{base}/projects/{proj['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    task = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Write spec", "project_id": proj["id"]})
    hidden = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Secret", "project_id": secret["id"]})
    return {"ws": ws, "base": base, "owner": owner, "lead": lead, "c1": c1, "c2": c2, "viewer": viewer,
            "outsider": outsider, "proj": proj, "secret": secret, "task": task, "hidden": hidden}


async def test_requires_tasks_and_guard(api, make_user, team):
    assert "tasks" in team["ws"]["modules"]          # requires: [tasks] auto-enabled
    u = await make_user("solo")
    ws = await api.create_workspace(u, "No WL", modules=["tasks"])
    r = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/worklogs", u, 404)
    assert r["type"].endswith("module-disabled")
    await api.req("GET", f"{team['base']}/worklogs", team["outsider"], 404)


async def test_task_validation_via_port(api, team):
    base, c1, task, hidden, proj, secret = (team[k] for k in ("base", "c1", "task", "hidden", "proj", "secret"))
    log = await api.req("POST", f"{base}/worklogs", c1, 201,
                        json={"task_id": task["id"], "work_date": "2026-12-01", "minutes": 90, "billable": True})
    assert log["project_id"] == proj["id"] and log["task_title"] == "Write spec"
    # a task the user cannot see, an unknown task, a mismatched project, bad minutes
    await api.req("POST", f"{base}/worklogs", c1, 422, json={"task_id": hidden["id"], "work_date": "2026-12-01", "minutes": 5})
    await api.req("POST", f"{base}/worklogs", c1, 422, json={"task_id": str(uuid.uuid4()), "work_date": "2026-12-01", "minutes": 5})
    await api.req("POST", f"{base}/worklogs", team["owner"], 422,
                  json={"task_id": task["id"], "project_id": secret["id"], "work_date": "2026-12-01", "minutes": 5})
    await api.req("POST", f"{base}/worklogs", c1, 422, json={"work_date": "2026-12-01", "minutes": 0})
    # viewers cannot log time
    await api.req("POST", f"{base}/worklogs", team["viewer"], 403,
                  json={"project_id": proj["id"], "work_date": "2026-12-01", "minutes": 30})


async def test_permissions_on_others_logs(api, team):
    base, c1, c2, lead, proj = (team[k] for k in ("base", "c1", "c2", "lead", "proj"))
    mine = await api.req("POST", f"{base}/worklogs", c1, 201,
                         json={"project_id": proj["id"], "work_date": "2026-12-02", "minutes": 60, "note": "pairing"})
    # owner of the log can edit with ETag protection
    r = await api.c.get(f"{base}/worklogs/{mine['id']}", headers=c1.headers)
    tag = r.headers["etag"]
    upd = await api.req("PATCH", f"{base}/worklogs/{mine['id']}", c1, 200, json={"minutes": 75}, headers={"If-Match": tag})
    assert upd["minutes"] == 75
    await api.req("PATCH", f"{base}/worklogs/{mine['id']}", c1, 412, json={"minutes": 80}, headers={"If-Match": tag})
    # another contributor can see it but not change or delete it
    await api.req("GET", f"{base}/worklogs/{mine['id']}", c2, 200)
    await api.req("PATCH", f"{base}/worklogs/{mine['id']}", c2, 403, json={"minutes": 1})
    await api.req("DELETE", f"{base}/worklogs/{mine['id']}", c2, 403)
    # the project lead can edit and delete others' logs
    await api.req("PATCH", f"{base}/worklogs/{mine['id']}", lead, 200, json={"billable": True})
    await api.req("DELETE", f"{base}/worklogs/{mine['id']}", lead, 204)
    # own workspace-level log: delete own always allowed; others' needs a workspace manager
    own = await api.req("POST", f"{base}/worklogs", c2, 201, json={"work_date": "2026-12-02", "minutes": 15})
    await api.req("DELETE", f"{base}/worklogs/{own['id']}", c1, 403)
    await api.req("DELETE", f"{base}/worklogs/{own['id']}", c2, 204)


async def test_totals_list_port_and_event(api, team, dispatcher, engine):
    base, c1, c2, proj, task = (team[k] for k in ("base", "c1", "c2", "proj", "task"))
    await api.req("POST", f"{base}/worklogs", c1, 201,
                  json={"task_id": task["id"], "work_date": "2026-12-01", "minutes": 120, "billable": True})
    await api.req("POST", f"{base}/worklogs", c2, 201,
                  json={"project_id": proj["id"], "work_date": "2026-12-03", "minutes": 30})
    await api.req("POST", f"{base}/worklogs", c1, 201, json={"work_date": "2026-11-20", "minutes": 10})
    week = await api.req("GET", f"{base}/worklogs?user=me&from=2026-11-30&to=2026-12-06", c1, 200)
    assert week["total_minutes"] == 120 and [w["minutes"] for w in week["items"]] == [120]
    totals = await api.req("GET", f"{base}/worklog-totals?project_id={proj['id']}", c2, 200)
    assert totals["minutes"] == 150 and totals["billable_minutes"] == 120
    assert {m["user"]["id"]: m["minutes"] for m in totals["members"]} == {str(c1.id): 120, str(c2.id): 30}
    await api.req("GET", f"{base}/worklog-totals?project_id={team['secret']['id']}", c1, 404)

    port = get_registry().get_port("worklogs")
    async with engine.begin() as conn:
        assert await port.totals_for_project(conn, uuid.UUID(proj["id"])) == {"minutes": 150, "billable_minutes": 120}

    await dispatcher.drain()
    tl = await api.req("GET", f"{base}/timeline?project_id={proj['id']}", c1, 200)
    assert "logged worklog “2h on Write spec”" in [e["summary"] for e in tl["items"]]
    entry = next(e for e in tl["items"] if e["summary"] == "logged worklog “2h on Write spec”")
    assert entry["path"] == "time?week=2026-11-30"

    page1 = await api.req("GET", f"{base}/worklogs?user=all&limit=1", c1, 200)
    page2 = await api.req("GET", f"{base}/worklogs?user=all&limit=1&cursor={page1['next_cursor']}", c1, 200)
    assert page1["items"][0]["id"] != page2["items"][0]["id"]
