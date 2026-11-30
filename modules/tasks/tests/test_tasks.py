"""Tasks: CRUD, board ordering, permissions, events → timeline, action items → tasks, links."""

import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import text

from aayama_api.sdk import publish
from modules.tasks.backend.domain import due_window, position_between


def test_position_between():
    assert position_between(1024.0, 2048.0, 4096.0) == 1536.0
    assert position_between(None, None, 4096.0) == 5120.0
    assert position_between(1024.0, None, 0) == 2048.0
    assert position_between(None, 1024.0, 0) == 0.0
    assert position_between(1.0, 1.0 + 1e-9, 0) is None
    today = date(2026, 12, 2)
    assert due_window("overdue", today) == (None, date(2026, 12, 1), True)
    assert due_window("soon", today) == (today, today + timedelta(days=7), True)


@pytest.fixture
async def office(api, make_user):
    owner, editor, viewer, guest, outsider = [await make_user(n) for n in ("owner", "editor", "viewer", "guest", "out")]
    org = await api.create_org(owner, f"Tasks Org {uuid.uuid4().hex[:4]}")
    ws = await api.create_workspace(owner, "Tasks Office", org_id=org["id"], modules=["projects", "tasks"])
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    gcode = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", owner, 201,
                           json={"default_role": "guest"}))["code"]
    await api.join(guest, gcode)
    projects = f"/api/v1/workspaces/{ws['id']}/projects"
    shared = await api.req("POST", projects, owner, 201, json={"name": "Shared"})
    secret = await api.req("POST", projects, owner, 201, json={"name": "Secret"})
    await api.req("POST", f"{projects}/{shared['id']}/members", owner, 201,
                  json={"user_id": str(guest.id), "role": "contributor"})
    return {"ws": ws, "base": f"/api/v1/workspaces/{ws['id']}", "owner": owner, "editor": editor, "viewer": viewer,
            "guest": guest, "outsider": outsider, "shared": shared, "secret": secret}


async def test_crud_etag_idempotency_and_detail(api, office):
    base, owner = office["base"], office["owner"]
    key = {"Idempotency-Key": f"task-{uuid.uuid4()}"}
    body = {"title": "Write spec", "priority": "high", "due_date": "2026-12-10", "labels": ["#spec", "Docs"]}
    a = await api.req("POST", f"{base}/tasks", owner, 201, json=body, headers=key)
    b = await api.req("POST", f"{base}/tasks", owner, 201, json=body, headers=key)
    assert a["id"] == b["id"] and a["path"] == f"tasks?task={a['id']}"
    assert sorted(lbl["name"] for lbl in a["labels"]) == ["Docs", "spec"]

    r = await api.c.get(f"{base}/tasks/{a['id']}", headers=owner.headers)
    assert r.status_code == 200
    etag = r.headers["etag"]
    upd = await api.req("PATCH", f"{base}/tasks/{a['id']}", owner, 200, json={"title": "Write the spec"},
                        headers={"If-Match": etag})
    assert upd["title"] == "Write the spec"
    await api.req("PATCH", f"{base}/tasks/{a['id']}", owner, 412, json={"title": "stale"}, headers={"If-Match": etag})

    sub = await api.req("POST", f"{base}/tasks/{a['id']}/subtasks", owner, 201, json={"title": "Outline"})
    await api.req("PATCH", f"{base}/tasks/{a['id']}/subtasks/{sub['id']}", owner, 200, json={"done": True})
    c = await api.req("POST", f"{base}/tasks/{a['id']}/comments", owner, 201, json={"body": "Looks good"})
    assert c["author"]["id"] == str(owner.id) and c["body"] == "Looks good"
    blocker = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Research"})
    await api.req("POST", f"{base}/tasks/{a['id']}/dependencies", owner, 201, json={"blocker_id": blocker["id"]})
    await api.req("POST", f"{base}/tasks/{blocker['id']}/dependencies", owner, 422, json={"blocker_id": a["id"]})
    detail = await api.req("GET", f"{base}/tasks/{a['id']}", owner, 200)
    assert detail["subtasks_done"] == 1 and detail["comment_count"] == 1
    assert [d["id"] for d in detail["blocked_by"]] == [blocker["id"]]
    assert [x["body"] for x in await api.req("GET", f"{base}/tasks/{a['id']}/comments", owner, 200)] == ["Looks good"]

    page = await api.req("GET", f"{base}/tasks?label=spec", owner, 200)
    assert [t["id"] for t in page["items"]] == [a["id"]]
    await api.req("DELETE", f"{base}/tasks/{a['id']}", owner, 204)
    await api.req("GET", f"{base}/tasks/{a['id']}", owner, 404)


async def test_board_reorder_and_pagination(api, office):
    base, owner, p = office["base"], office["owner"], office["shared"]
    ids = [(await api.req("POST", f"{base}/tasks", owner, 201, json={"title": f"Card {i}", "project_id": p["id"]}))["id"]
           for i in range(3)]

    def order(page):
        return [t["id"] for t in page["items"]]

    col = await api.req("GET", f"{base}/projects/{p['id']}/tasks?status=todo", owner, 200)
    assert order(col) == ids
    # move the last card to the top of the column
    await api.req("POST", f"{base}/tasks/{ids[2]}/move", owner, 200, json={"status": "todo", "before_id": ids[0]})
    col = await api.req("GET", f"{base}/tasks?project_id={p['id']}&status=todo", owner, 200)
    assert order(col) == [ids[2], ids[0], ids[1]]
    # move between two cards
    await api.req("POST", f"{base}/tasks/{ids[1]}/move", owner, 200,
                  json={"status": "todo", "after_id": ids[2], "before_id": ids[0]})
    col = await api.req("GET", f"{base}/tasks?project_id={p['id']}&status=todo", owner, 200)
    assert order(col) == [ids[2], ids[1], ids[0]]
    # move to another column → completed_at set
    moved = await api.req("POST", f"{base}/tasks/{ids[0]}/move", owner, 200, json={"status": "done"})
    assert moved["status"] == "done" and moved["completed_at"]
    # cursor pagination walks every row exactly once
    page1 = await api.req("GET", f"{base}/tasks?project_id={p['id']}&limit=2", owner, 200)
    assert page1["next_cursor"] and len(page1["items"]) == 2
    page2 = await api.req("GET", f"{base}/tasks?project_id={p['id']}&limit=2&cursor={page1['next_cursor']}", owner, 200)
    assert set(order(page1)) | set(order(page2)) == set(ids)
    stats = {x["id"]: x["progress"] for x in await api.req("GET", f"{base}/projects", owner, 200)}
    assert stats[p["id"]]["total"] == 3 and stats[p["id"]]["done"] == 1


async def test_permissions_viewer_outsider_guest(api, office):
    base, owner, viewer, guest, outsider = (office[k] for k in ("base", "owner", "viewer", "guest", "outsider"))
    shared, secret = office["shared"], office["secret"]
    await api.req("POST", f"{base}/tasks", viewer, 403, json={"title": "Nope"})
    await api.req("GET", f"{base}/tasks", viewer, 200)
    await api.req("GET", f"{base}/tasks", outsider, 404)
    await api.req("POST", f"{base}/tasks", outsider, 404, json={"title": "Nope"})

    ws_task = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Workspace-level"})
    s_task = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Shared task", "project_id": shared["id"]})
    x_task = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Secret task", "project_id": secret["id"]})
    seen = {t["id"] for t in (await api.req("GET", f"{base}/tasks", guest, 200))["items"]}
    assert seen == {s_task["id"]}
    await api.req("GET", f"{base}/tasks/{x_task['id']}", guest, 404)
    await api.req("GET", f"{base}/tasks/{ws_task['id']}", guest, 404)
    await api.req("GET", f"{base}/tasks?project_id={secret['id']}", guest, 404)
    # guest contributor can create inside their project only
    await api.req("POST", f"{base}/tasks", guest, 201, json={"title": "Guest task", "project_id": shared["id"]})
    await api.req("POST", f"{base}/tasks", guest, 404, json={"title": "Guest ws task"})
    # search and linkables respect visibility
    found = await api.req("GET", f"/api/v1/search?q=task&workspace_id={office['ws']['id']}", guest, 200)
    assert {f["id"] for f in found if f["type"] == "task"} == {s_task["id"]} | {
        t["id"] for t in (await api.req("GET", f"{base}/tasks?q=Guest", guest, 200))["items"]}
    # assignee must be able to see the task
    await api.req("POST", f"{base}/tasks", owner, 422, json={"title": "x", "project_id": secret["id"],
                                                          "assignee_id": str(guest.id)})
    await api.req("POST", f"{base}/tasks", owner, 422, json={"title": "x", "assignee_id": str(outsider.id)})
    # viewer cannot be made to assign; editors can delete workspace tasks, viewers cannot
    await api.req("DELETE", f"{base}/tasks/{ws_task['id']}", viewer, 403)
    await api.req("DELETE", f"{base}/tasks/{ws_task['id']}", office["editor"], 204)


async def test_module_disabled_guard(api, make_user):
    u = await make_user("nomod")
    ws = await api.create_workspace(u, "No Tasks", modules=["projects"])
    r = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/tasks", u, 404)
    assert r["type"].endswith("module-disabled")


async def test_events_reach_timeline_and_assignee_notified(api, office, dispatcher, engine):
    base, owner, editor = office["base"], office["owner"], office["editor"]
    t = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Ship release"})
    await api.req("PATCH", f"{base}/tasks/{t['id']}", owner, 200, json={"assignee_id": str(editor.id)})
    await api.req("PATCH", f"{base}/tasks/{t['id']}", owner, 200, json={"status": "done"})
    await dispatcher.drain()
    tl = await api.req("GET", f"/api/v1/workspaces/{office['ws']['id']}/timeline?entity_type=task&entity_id={t['id']}",
                       owner, 200)
    summaries = [e["summary"] for e in tl["items"]]
    assert "completed task “Ship release”" in summaries      # phase-3 gate
    assert "created task “Ship release”" in summaries
    assert "assigned task “Ship release”" in summaries
    assert all(e["path"] == f"tasks?task={t['id']}" for e in tl["items"])
    async with engine.begin() as conn:
        n = (await conn.execute(text("select count(*) from core.notifications where user_id = :u and type = 'task.assigned'"),
                                {"u": editor.id})).scalar()
        types = {r[0] for r in (await conn.execute(text(
            "select type from core.outbox where payload->>'task_id' = :t"), {"t": t["id"]})).fetchall()}
    assert n == 1
    assert {"task.created", "task.updated", "task.assigned", "task.completed"} <= types


async def test_action_item_event_creates_task_once(api, office, dispatcher, engine):
    """Phase-5 gate: meeting action items become tasks through events, not direct calls."""
    ws_id, owner, editor, shared = office["ws"]["id"], office["owner"], office["editor"], office["shared"]
    payload = {"item_id": str(uuid.uuid4()), "meeting_id": str(uuid.uuid4()), "title": "Send minutes",
               "assignee_id": str(owner.id), "due_date": "2026-12-05", "project_id": shared["id"]}
    async with engine.begin() as conn:
        ev_id = await publish(conn, "meeting.action_item_created", payload, workspace_id=uuid.UUID(ws_id),
                              actor_id=editor.id)
    await dispatcher.drain()
    async with engine.begin() as conn:  # replaying the same event must not duplicate the task
        await conn.execute(text("delete from core.processed_events where event_id = :e"), {"e": ev_id})
        await conn.execute(text("update core.outbox set published_at = null where id = :e"), {"e": ev_id})
    await dispatcher.drain()
    items = (await api.req("GET", f"/api/v1/workspaces/{ws_id}/tasks?q=Send minutes", owner, 200))["items"]
    assert len(items) == 1
    task = items[0]
    assert task["project_id"] == shared["id"] and task["due_date"] == "2026-12-05"
    assert task["assignee"]["id"] == str(owner.id)
    tl = await api.req("GET", f"/api/v1/workspaces/{ws_id}/timeline?entity_type=task&entity_id={task['id']}", owner, 200)
    assert "created task “Send minutes”" in [e["summary"] for e in tl["items"]]


async def test_link_task_to_project_and_milestones(api, office, dispatcher):
    base, owner, editor, shared = office["base"], office["owner"], office["editor"], office["shared"]
    t = await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Linked task"})
    await api.req("POST", f"{base}/links", owner, 201, json={"source_type": "task", "source_id": t["id"],
                                                          "target_type": "project", "target_id": shared["id"],
                                                          "relation": "relates_to"})
    links = await api.req("GET", f"{base}/links?entity_type=project&entity_id={shared['id']}", owner, 200)
    assert [lnk["entity"]["id"] for lnk in links] == [t["id"]]
    assert links[0]["entity"]["path"] == f"tasks?task={t['id']}"

    # milestones: lead-level manage; editor isn't a member of the project → 404
    await api.req("POST", f"{base}/milestones", editor, 404, json={"project_id": shared["id"], "title": "Beta"})
    ms = await api.req("POST", f"{base}/milestones", owner, 201, json={"project_id": shared["id"], "title": "Beta"})
    pt = await api.req("POST", f"{base}/tasks", owner, 201,
                       json={"title": "In beta", "project_id": shared["id"], "milestone_id": ms["id"], "status": "done"})
    await api.req("POST", f"{base}/tasks", owner, 422, json={"title": "Wrong", "milestone_id": ms["id"]})
    listed = await api.req("GET", f"{base}/milestones?project_id={shared['id']}", owner, 200)
    assert listed[0]["total"] == 1 and listed[0]["percent"] == 100
    done = await api.req("PATCH", f"{base}/milestones/{ms['id']}", owner, 200, json={"completed": True})
    assert done["completed_at"]
    await dispatcher.drain()
    tl = await api.req("GET", f"{base}/timeline?project_id={shared['id']}", owner, 200)
    assert "completed milestone “Beta”" in [e["summary"] for e in tl["items"]]
    assert pt["milestone_title"] == "Beta"


async def test_port_and_action(api, office, engine):
    from aayama_api.sdk import Event, get_registry

    ws_id, owner = uuid.UUID(office["ws"]["id"]), office["owner"]
    port = get_registry().get_port("tasks")
    async with engine.begin() as conn:
        created = await port.create_task(conn, ws_id, owner.id, title="From port", project_id=uuid.UUID(office["shared"]["id"]))
        got = await port.get_task(conn, ws_id, created["id"], owner.id)
        listed = await port.list_for_project(conn, ws_id, uuid.UUID(office["shared"]["id"]), owner.id)
        hidden = await port.get_task(conn, ws_id, created["id"], office["outsider"].id)
        action = get_registry().actions()["tasks.create_task"][2]
        ev = Event(id=uuid.uuid4(), type="x.y", version=1, occurred_at=None, workspace_id=ws_id,  # type: ignore[arg-type]
                   actor_id=owner.id, payload={})
        res = await action(conn, ws_id, {"title": "Automated", "due_in_days": 2}, ev)
    assert got["title"] == "From port" and created["id"] in [x["id"] for x in listed]
    assert hidden is None and res["title"] == "Automated"
