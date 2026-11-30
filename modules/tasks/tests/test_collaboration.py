"""Team collaboration: assignment → notification, work actions + history, accept, mentions, due reminders,
the Team view, bulk assign and the notifications API."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import text

from aayama_api.sdk import get_registry
from modules.tasks.backend.domain import mention_tokens, person_handles, status_change_verb


def test_domain_helpers():
    assert mention_tokens("ping @asha and @Ravi.K. — mail a@b.com") == {"asha", "ravi.k"}
    assert {"asha", "asharao", "asha.r"} <= person_handles("Asha Rao", "asha.r@x.com")
    assert status_change_verb("todo", "in_progress") == "started"
    assert status_change_verb("in_progress", "todo") == "paused"
    assert status_change_verb("blocked", "in_progress") == "resumed"
    assert status_change_verb("done", "todo") == "reopened"


@pytest.fixture
async def team(api, make_user):
    tag = uuid.uuid4().hex[:4]
    owner, lead, alice, bob = [await make_user(f"{n}{tag}") for n in ("owner", "lead", "alice", "bob")]
    org = await api.create_org(owner, f"Team Org {tag}")
    ws = await api.create_workspace(owner, "Team Office", org_id=org["id"], modules=["projects", "tasks", "worklogs"])
    base = f"/api/v1/workspaces/{ws['id']}"
    for u in (lead, alice, bob):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"{base}/members", owner, 201, json={"user_id": str(u.id), "role": "editor"})
    proj = await api.req("POST", f"{base}/projects", owner, 201, json={"name": f"Launch {tag}"})
    for u, role in ((lead, "lead"), (alice, "contributor"), (bob, "contributor")):
        await api.req("POST", f"{base}/projects/{proj['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    return {"ws": ws, "base": base, "project": proj, "owner": owner, "lead": lead, "alice": alice, "bob": bob,
            "tag": tag}


async def _notes(engine, user, task_id=None):
    async with engine.begin() as conn:
        rows = (await conn.execute(text(
            """select type, title, link, actor_id from core.notifications
               where user_id = :u and (cast(:t as text) is null or link like '%' || :t)
               order by created_at, id"""), {"u": user.id, "t": task_id})).mappings().all()
    return [dict(r) for r in rows]


async def test_assign_reassign_notifies_and_never_self(api, team, engine):
    base, owner, alice, bob, p = (team[k] for k in ("base", "owner", "alice", "bob", "project"))
    t = await api.req("POST", f"{base}/tasks", owner, 201,
                      json={"title": "Draft press kit", "project_id": p["id"], "assignee_id": str(alice.id)})
    assert t["assigner"]["id"] == str(owner.id) and t["assigned_at"] and t["accepted_at"] is None
    got = await _notes(engine, alice, t["id"])
    assert [n["type"] for n in got] == ["task.assigned"]
    assert got[0]["link"] == f"/w/{team['ws']['slug']}/tasks?task={t['id']}" and got[0]["actor_id"] == owner.id
    assert "Draft press kit" in got[0]["title"]
    assert await _notes(engine, owner, t["id"]) == []

    await api.req("PATCH", f"{base}/tasks/{t['id']}", owner, 200, json={"assignee_id": str(bob.id)})
    assert [n["type"] for n in await _notes(engine, bob, t["id"])] == ["task.assigned"]
    assert [n["type"] for n in await _notes(engine, alice, t["id"])] == ["task.assigned", "task.unassigned"]

    # taking an unassigned task yourself: no notification, auto-accepted
    own = await api.req("POST", f"{base}/tasks", bob, 201, json={"title": "Mine", "project_id": p["id"]})
    mine = await api.req("PATCH", f"{base}/tasks/{own['id']}", bob, 200, json={"assignee_id": str(bob.id)})
    assert mine["accepted_at"] is not None
    assert await _notes(engine, bob, own["id"]) == []

    # "Assigned by me" filter
    by_me = await api.req("GET", f"{base}/tasks?assigned_by=me", owner, 200)
    assert [x["id"] for x in by_me["items"]] == [t["id"]]


async def test_work_actions_history_and_status_notifications(api, team, engine):
    base, owner, lead, alice, bob, p = (team[k] for k in ("base", "owner", "lead", "alice", "bob", "project"))
    t = await api.req("POST", f"{base}/tasks", lead, 201,
                      json={"title": "Fix checkout", "project_id": p["id"], "assignee_id": str(alice.id)})
    started = await api.req("POST", f"{base}/tasks/{t['id']}/actions/start", alice, 200)
    assert started["status"] == "in_progress" and started["started_at"] and started["accepted_at"]
    await api.req("POST", f"{base}/tasks/{t['id']}/actions/block", alice, 422, json={"reason": " "})
    blocked = await api.req("POST", f"{base}/tasks/{t['id']}/actions/block", alice, 200,
                            json={"reason": "Waiting for API keys"})
    assert blocked["status"] == "blocked" and blocked["blocked_reason"] == "Waiting for API keys"
    resumed = await api.req("POST", f"{base}/tasks/{t['id']}/actions/start", alice, 200)
    assert resumed["blocked_reason"] is None and resumed["started_at"] == started["started_at"]
    done = await api.req("POST", f"{base}/tasks/{t['id']}/actions/done", alice, 200)
    assert done["status"] == "done" and done["completed_at"]
    await api.req("POST", f"{base}/tasks/{t['id']}/actions/explode", alice, 422)

    # project owner (owner), lead (creator + assigner) hear about every change; alice (actor) and bob don't
    for who in (owner, lead):
        types = [n["type"] for n in await _notes(engine, who, t["id"])]
        assert types.count("task.status_changed") == 3 and types.count("task.completed") == 1, types
    assert all(n["type"] == "task.assigned" for n in await _notes(engine, alice, t["id"]))
    assert await _notes(engine, bob, t["id"]) == []
    blocked_note = [n for n in await _notes(engine, owner, t["id"]) if "blocked" in n["title"]]
    assert blocked_note and blocked_note[0]["actor_id"] == alice.id

    hist = await api.req("GET", f"{base}/tasks/{t['id']}/activity", owner, 200)
    kinds = [(h["kind"], h["from_value"], h["to_value"]) for h in reversed(hist)]
    assert kinds[:2] == [("created", None, "todo"), ("assigned", None, alice.email.split("-")[0])]
    assert ("status", "todo", "in_progress") in kinds and ("status", "in_progress", "blocked") in kinds
    assert ("status", "in_progress", "done") in kinds
    blocked_row = next(h for h in hist if h["to_value"] == "blocked")
    assert blocked_row["note"] == "Waiting for API keys" and blocked_row["actor"]["id"] == str(alice.id)

    # board drag also lands in history; viewers outside the project cannot read it
    await api.req("POST", f"{base}/tasks/{t['id']}/move", owner, 200, json={"status": "todo"})
    hist = await api.req("GET", f"{base}/tasks/{t['id']}/activity", owner, 200)
    assert hist[0]["kind"] == "status" and hist[0]["data"]["verb"] == "reopened"


async def test_accept_flow(api, team, engine):
    base, owner, alice, bob, p = (team[k] for k in ("base", "owner", "alice", "bob", "project"))
    t = await api.req("POST", f"{base}/tasks", owner, 201,
                      json={"title": "Review copy", "project_id": p["id"], "assignee_id": str(alice.id)})
    await api.req("POST", f"{base}/tasks/{t['id']}/accept", bob, 403)
    ok = await api.req("POST", f"{base}/tasks/{t['id']}/accept", alice, 200)
    assert ok["accepted_at"]
    again = await api.req("POST", f"{base}/tasks/{t['id']}/accept", alice, 200)
    assert again["accepted_at"] == ok["accepted_at"]
    assert [n["type"] for n in await _notes(engine, owner, t["id"])] == ["task.accepted"]
    hist = await api.req("GET", f"{base}/tasks/{t['id']}/activity", alice, 200)
    assert [h["kind"] for h in hist].count("accepted") == 1
    # reassigning resets acceptance
    re = await api.req("PATCH", f"{base}/tasks/{t['id']}", owner, 200, json={"assignee_id": str(bob.id)})
    assert re["accepted_at"] is None


async def test_comments_and_mentions(api, team, engine):
    base, owner, lead, alice, bob, p = (team[k] for k in ("base", "owner", "lead", "alice", "bob", "project"))
    t = await api.req("POST", f"{base}/tasks", owner, 201,
                      json={"title": "Plan webinar", "project_id": p["id"], "assignee_id": str(bob.id)})
    alice_handle = f"alice{team['tag']}"
    await api.req("POST", f"{base}/tasks/{t['id']}/comments", bob, 201,
                  json={"body": f"@{alice_handle} can you check the slides? @nobody"})
    assert [n["type"] for n in await _notes(engine, alice, t["id"])] == ["task.mentioned"]
    assert [n["type"] for n in await _notes(engine, owner, t["id"])] == ["task.commented"]   # creator + assigner
    assert [n["type"] for n in await _notes(engine, bob, t["id"])] == ["task.assigned"]       # never self
    assert await _notes(engine, lead, t["id"]) == []
    # assignee hears about comments by others
    await api.req("POST", f"{base}/tasks/{t['id']}/comments", owner, 201, json={"body": "Thanks!"})
    assert [n["type"] for n in await _notes(engine, bob, t["id"])] == ["task.assigned", "task.commented"]
    hist = await api.req("GET", f"{base}/tasks/{t['id']}/activity", owner, 200)
    assert [h["kind"] for h in hist].count("comment") == 2


async def test_block_reason_required_only_for_the_block_action(api, team):
    base, owner, alice, p = (team[k] for k in ("base", "owner", "alice", "project"))
    tasks = [await api.req("POST", f"{base}/tasks", owner, 201, json={
        "title": f"T{i}", "project_id": p["id"], "assignee_id": str(alice.id)}) for i in range(3)]
    moved = await api.req("POST", f"{base}/tasks/{tasks[0]['id']}/move", owner, 200, json={"status": "blocked"})
    assert moved["status"] == "blocked" and moved["blocked_reason"] is None           # board drag
    patched = await api.req("PATCH", f"{base}/tasks/{tasks[1]['id']}", owner, 200, json={"status": "blocked"})
    assert patched["status"] == "blocked" and patched["blocked_reason"] is None
    await api.req("POST", f"{base}/tasks/{tasks[2]['id']}/actions/block", owner, 422, json={"reason": ""})
    # the reason offered after a drag is saved through the action on the already-blocked task
    later = await api.req("POST", f"{base}/tasks/{tasks[0]['id']}/actions/block", owner, 200,
                          json={"reason": "Waiting on legal"})
    assert later["status"] == "blocked" and later["blocked_reason"] == "Waiting on legal"


async def test_due_reminders_once_per_day(api, team, engine):
    base, owner, alice, p = (team[k] for k in ("base", "owner", "alice", "project"))
    today = datetime.now(UTC).date()   # the workspace is pinned to UTC below
    soon = await api.req("POST", f"{base}/tasks", owner, 201, json={
        "title": "Due tomorrow", "project_id": p["id"], "assignee_id": str(alice.id),
        "due_date": (today + timedelta(days=1)).isoformat()})
    late = await api.req("POST", f"{base}/tasks", owner, 201, json={
        "title": "Late one", "project_id": p["id"], "assignee_id": str(alice.id),
        "due_date": (today - timedelta(days=3)).isoformat()})
    await api.req("POST", f"{base}/tasks", owner, 201, json={
        "title": "Done late", "project_id": p["id"], "assignee_id": str(alice.id), "status": "done",
        "due_date": (today - timedelta(days=3)).isoformat()})
    job = get_registry().modules["tasks"].backend.jobs["tasks.due_reminders"]
    # pin the workspace to UTC so "tomorrow" is unambiguous for the test
    async with engine.begin() as conn:
        await conn.execute(text("update core.workspaces set timezone = 'UTC' where id = :w"), {"w": team["ws"]["id"]})
    async with engine.begin() as conn:
        first = await job.handler(conn)
    async with engine.begin() as conn:
        second = await job.handler(conn)
    assert first >= 3 and second == 0
    assert [n["type"] for n in await _notes(engine, alice, soon["id"])][-1] == "task.due_soon"
    assert [n["type"] for n in await _notes(engine, alice, late["id"])][-1] == "task.overdue"
    assert [n["type"] for n in await _notes(engine, owner, late["id"])] == ["task.overdue"]   # the assigner too


async def test_due_tomorrow_not_starved_by_overdue_backlog(api, team, engine):
    """With a small batch, a backlog of overdue tasks must not keep a due-tomorrow reminder from firing,
    already-reminded tasks leave the batch, and deleted/archived workspaces are skipped. Runs in a
    rolled-back transaction with only this workspace's tasks module on, so other tests' data can't interfere."""
    from modules.tasks.backend.service import due_reminders

    base, owner, alice, p, ws = (team[k] for k in ("base", "owner", "alice", "project", "ws"))
    today = datetime.now(UTC).date()
    late = [await api.req("POST", f"{base}/tasks", owner, 201, json={
        "title": f"Late {i}", "project_id": p["id"], "assignee_id": str(alice.id),
        "due_date": (today - timedelta(days=10 - i)).isoformat()}) for i in range(5)]
    soon = await api.req("POST", f"{base}/tasks", owner, 201, json={
        "title": "Due tomorrow", "project_id": p["id"], "assignee_id": str(alice.id),
        "due_date": (today + timedelta(days=1)).isoformat()})

    async def reminded(conn, kind):
        return {str(r[0]) for r in (await conn.execute(text(
            "select task_id from tasks.task_reminders where user_id = :u and kind = :k"),
            {"u": alice.id, "k": kind})).all()}

    async with engine.connect() as conn:
        tx = await conn.begin()
        await conn.execute(text("update core.workspaces set timezone = 'UTC' where id = :w"), {"w": ws["id"]})
        await conn.execute(text("""update core.workspace_modules set enabled = false
                                   where module_key = 'tasks' and workspace_id <> :w"""), {"w": ws["id"]})
        for flag in ("deleted_at", "archived_at"):
            await conn.execute(text(f"update core.workspaces set {flag} = now() where id = :w"), {"w": ws["id"]})
            assert await due_reminders(conn, limit=2) == 0
            await conn.execute(text(f"update core.workspaces set {flag} = null where id = :w"), {"w": ws["id"]})

        await due_reminders(conn, limit=2)
        assert await reminded(conn, "due_tomorrow") == {soon["id"]}
        assert len(await reminded(conn, "overdue")) == 2
        await due_reminders(conn, limit=2)                       # the next run moves on to the rest
        assert len(await reminded(conn, "overdue")) == 4
        await due_reminders(conn, limit=2)
        assert await reminded(conn, "overdue") == {t["id"] for t in late}
        assert await due_reminders(conn, limit=2) == 0
        await tx.rollback()


async def test_team_summary_visibility(api, team):
    base, owner, lead, alice, bob, p = (team[k] for k in ("base", "owner", "lead", "alice", "bob", "project"))
    a1 = await api.req("POST", f"{base}/tasks", owner, 201, json={
        "title": "A1", "project_id": p["id"], "assignee_id": str(alice.id), "due_date": "2020-01-01"})
    await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "A2", "project_id": p["id"],
                                                          "assignee_id": str(alice.id)})
    await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "B1", "project_id": p["id"],
                                                          "assignee_id": str(bob.id), "status": "done"})
    await api.req("POST", f"{base}/tasks", owner, 201, json={"title": "Nobody's", "project_id": p["id"]})
    await api.req("POST", f"{base}/tasks/{a1['id']}/actions/start", alice, 200)

    for viewer in (owner, lead):
        s = await api.req("GET", f"{base}/projects/{p['id']}/task-team", viewer, 200)
        assert s["can_view_all"] is True and s["unassigned_open"] == 1
        by = {m["user"]["id"]: m for m in s["members"]}
        assert {str(u.id) for u in (owner, lead, alice, bob)} <= set(by)
        a = by[str(alice.id)]
        assert (a["todo"], a["in_progress"], a["open"], a["overdue"]) == (1, 1, 2, 1)
        assert a["current_task"]["id"] == a1["id"] and a["last_activity_at"] and a["not_accepted"] == 1
        assert by[str(bob.id)]["done"] == 1 and by[str(bob.id)]["done_this_week"] == 1
    mine = await api.req("GET", f"{base}/projects/{p['id']}/task-team", alice, 200)
    assert mine["can_view_all"] is False and [m["user"]["id"] for m in mine["members"]] == [str(alice.id)]
    assert mine["unassigned_open"] == 0


async def test_bulk_assign_is_all_or_nothing(api, team, engine, make_user):
    base, owner, alice, p = (team[k] for k in ("base", "owner", "alice", "project"))
    ids = [(await api.req("POST", f"{base}/tasks", owner, 201, json={"title": f"Bulk {i}", "project_id": p["id"]}))["id"]
           for i in range(3)]
    out = await api.req("POST", f"{base}/tasks/bulk", owner, 200,
                        json={"task_ids": ids, "assignee_id": str(alice.id), "priority": "high"})
    assert {t["assignee"]["id"] for t in out["items"]} == {str(alice.id)}
    assert len([n for n in await _notes(engine, alice) if n["type"] == "task.assigned"
                and any(n["link"].endswith(i) for i in ids)]) == 3
    stranger = await make_user("stranger")
    await api.req("POST", f"{base}/tasks/bulk", owner, 422, json={"task_ids": ids, "assignee_id": str(stranger.id)})
    after = await api.req("GET", f"{base}/tasks?project_id={p['id']}&assignee={alice.id}", owner, 200)
    assert {t["id"] for t in after["items"]} >= set(ids)
    await api.req("POST", f"{base}/tasks/bulk", owner, 422, json={"task_ids": ids})
    unassigned = await api.req("POST", f"{base}/tasks/bulk", owner, 200, json={"task_ids": ids, "assignee_id": None})
    assert all(t["assignee"] is None for t in unassigned["items"])


async def test_worklog_event_lands_in_history(api, team, dispatcher):
    base, alice, owner, p = (team[k] for k in ("base", "alice", "owner", "project"))
    t = await api.req("POST", f"{base}/tasks", owner, 201,
                      json={"title": "Timed", "project_id": p["id"], "assignee_id": str(alice.id)})
    await api.req("POST", f"{base}/worklogs", alice, 201,
                  json={"task_id": t["id"], "work_date": date.today().isoformat(), "minutes": 45})
    await dispatcher.drain()
    await dispatcher.drain()
    hist = await api.req("GET", f"{base}/tasks/{t['id']}/activity", owner, 200)
    logged = [h for h in hist if h["kind"] == "time_logged"]
    assert len(logged) == 1 and logged[0]["data"]["minutes"] == 45 and logged[0]["actor"]["id"] == str(alice.id)


async def test_notifications_api_and_project_added(api, team, make_user):
    base, owner, alice, p = (team[k] for k in ("base", "owner", "alice", "project"))
    t = await api.req("POST", f"{base}/tasks", owner, 201,
                      json={"title": "Notify me", "project_id": p["id"], "assignee_id": str(alice.id)})
    feed = await api.req("GET", "/api/v1/notifications", alice, 200)
    item = next(n for n in feed["items"] if n["link"] and n["link"].endswith(t["id"]))
    assert item["type"] == "task.assigned" and item["read"] is False and item["created_at"] and item["body"]
    assert item["actor"]["id"] == str(owner.id) and item["actor"]["display_name"]
    assert item["workspace_slug"] == team["ws"]["slug"]
    unread = feed["unread"]
    await api.req("POST", f"/api/v1/notifications/{item['id']}/read", alice, 200)
    await api.req("POST", f"/api/v1/notifications/{item['id']}/read", owner, 404)
    feed2 = await api.req("GET", "/api/v1/notifications", alice, 200)
    assert feed2["unread"] == unread - 1
    assert next(n for n in feed2["items"] if n["id"] == item["id"])["read"] is True

    added = next(n for n in feed2["items"] if n["type"] == "project.member_added")
    assert added["link"] == f"/w/{team['ws']['slug']}/projects/{p['slug']}" and added["actor"]["id"] == str(owner.id)
