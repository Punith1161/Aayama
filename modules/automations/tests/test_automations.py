"""Automations: rule CRUD + permissions, engine idempotency, failure isolation, depth limit."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import pytest

from aayama_api.sdk import get_registry, publish


def base(ws: dict[str, Any]) -> str:
    return f"/api/v1/workspaces/{ws['id']}/automations"


def rule_body(trigger: str = "test.happened@1", **kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "name": "Ping me", "trigger_type": trigger,
        "condition": {"all": [{"field": "payload.priority", "op": "eq", "value": "high"}]},
        "action_key": "automations.notify",
        "action_params": {"user": "actor", "title": "High: {{payload.title}}", "body": "by {{actor_id}}"},
    }
    body.update(kw)
    return body


async def emit(engine, ws: dict[str, Any], actor_id: uuid.UUID | None, payload: dict[str, Any],
               type: str = "test.happened") -> uuid.UUID:
    async with engine.begin() as conn:
        return await publish(conn, type, payload, workspace_id=uuid.UUID(ws["id"]), actor_id=actor_id)


async def notifications(dsn: str, user_id: uuid.UUID, ws_id: str) -> list[asyncpg.Record]:
    conn = await asyncpg.connect(dsn)
    try:
        return await conn.fetch("select * from core.notifications where user_id = $1 and workspace_id = $2 "
                                "and type = 'automation.notify' order by created_at", user_id, uuid.UUID(ws_id))
    finally:
        await conn.close()


async def redeliver(dsn: str, event_id: uuid.UUID) -> None:
    """Simulate at-least-once re-delivery: forget the consumer dedupe and re-queue the event."""
    conn = await asyncpg.connect(dsn)
    try:
        await conn.execute("delete from core.processed_events where event_id = $1", event_id)
        await conn.execute("update core.outbox set published_at = null, attempts = 0 where id = $1", event_id)
    finally:
        await conn.close()


@pytest.fixture
def extra_actions():
    """Temporarily register test actions on a module's backend (registered_actions() reads them live)."""
    reg = get_registry()
    added: list[tuple[str, str]] = []

    def add(module_key: str, key: str, handler) -> None:
        reg.modules[module_key].backend.actions[key] = handler
        added.append((module_key, key))

    yield add
    for module_key, key in added:
        reg.modules[module_key].backend.actions.pop(key, None)


async def test_system_module_enabled_and_catalogue(api, make_user):
    u = await make_user("cat")
    ws = await api.create_workspace(u, modules=["projects"])
    assert "automations" in ws["modules"]
    cat = await api.req("GET", f"{base(ws)}/catalogue", u, 200)
    keys = [t["key"] for t in cat["triggers"]]
    assert "project.created@1" in keys
    notify = next(a for a in cat["actions"] if a["key"] == "automations.notify")
    assert notify["module"] == "automations" and notify["params_schema"]["user"]["required"] is True


async def test_rule_crud_validation_and_permissions(api, make_user):
    owner, editor, outsider = await make_user("own"), await make_user("ed"), await make_user("out")
    org = await api.create_org(owner, "Auto Org")
    ws = await api.create_workspace(owner, "Auto WS", org_id=org["id"])
    await api.join(editor, org["join_code"]["code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                  json={"user_id": str(editor.id), "role": "editor"})

    r = await api.req("POST", f"{base(ws)}/rules", owner, 201, json=rule_body())
    assert r["enabled"] and r["last_run_status"] is None
    # non-manager members can read but not manage
    await api.req("POST", f"{base(ws)}/rules", editor, 403, json=rule_body())
    await api.req("PATCH", f"{base(ws)}/rules/{r['id']}", editor, 403, json={"enabled": False})
    await api.req("DELETE", f"{base(ws)}/rules/{r['id']}", editor, 403)
    assert len(await api.req("GET", f"{base(ws)}/rules", editor, 200)) == 1
    await api.req("GET", f"{base(ws)}/rules", outsider, 404)

    bad = await api.req("POST", f"{base(ws)}/rules", owner, 422, json=rule_body(
        condition={"all": [{"field": "payload.priority", "op": "between", "value": 1}]}))
    assert "condition.all[0].op" in bad["detail"]
    bad = await api.req("POST", f"{base(ws)}/rules", owner, 422, json=rule_body(trigger="nope"))
    assert "trigger_type" in bad["detail"]
    bad = await api.req("POST", f"{base(ws)}/rules", owner, 422, json=rule_body(action_key="x.y"))
    assert "unknown action" in bad["detail"]
    bad = await api.req("POST", f"{base(ws)}/rules", owner, 422, json=rule_body(action_params={"user": "actor"}))
    assert "action_params.title" in bad["detail"]

    got = await api.c.get(f"{base(ws)}/rules/{r['id']}", headers=owner.headers)
    etag = got.headers["etag"]
    upd = await api.req("PATCH", f"{base(ws)}/rules/{r['id']}", owner, 200, json={"name": "Renamed"},
                        headers={"If-Match": etag})
    assert upd["name"] == "Renamed"
    await api.req("PATCH", f"{base(ws)}/rules/{r['id']}", owner, 412, json={"name": "Stale"},
                  headers={"If-Match": etag})
    await api.req("PATCH", f"{base(ws)}/rules/{r['id']}", owner, 422, json={"condition": {"not": 1}})

    test = await api.req("POST", f"{base(ws)}/rules/{r['id']}/test", editor, 200,
                         json={"payload": {"priority": "high", "title": "Sample"}})
    assert test["matched"] and test["would_run"] and test["params"]["title"] == "High: Sample"
    test = await api.req("POST", f"{base(ws)}/rules/{r['id']}/test", owner, 200, json={"payload": {"priority": "low"}})
    assert not test["matched"] and not test["would_run"]
    dry = await api.req("POST", f"{base(ws)}/dry-run", owner, 200,
                        json={"rule": rule_body(condition={}), "payload": {"title": "T"}})
    assert dry["would_run"] and dry["params"]["title"] == "High: T"
    runs = await api.req("GET", f"{base(ws)}/runs", owner, 200)
    assert runs["items"] == []   # tests have no side effects

    await api.req("DELETE", f"{base(ws)}/rules/{r['id']}", owner, 204)
    await api.req("GET", f"{base(ws)}/rules/{r['id']}", owner, 404)


async def test_rule_runs_once_even_when_redelivered(api, make_user, dispatcher, engine, migrated_dsn):
    u = await make_user("run")
    ws = await api.create_workspace(u)
    r = await api.req("POST", f"{base(ws)}/rules", u, 201, json=rule_body())
    await dispatcher.drain()

    low = await emit(engine, ws, u.id, {"priority": "low", "title": "Meh"})
    ev = await emit(engine, ws, u.id, {"priority": "high", "title": "Fire", "path": "tasks?task=1"})
    await dispatcher.drain()
    await dispatcher.drain()
    await redeliver(migrated_dsn, ev)
    await redeliver(migrated_dsn, low)
    await dispatcher.drain()

    notes = await notifications(migrated_dsn, u.id, ws["id"])
    assert len(notes) == 1
    assert notes[0]["title"] == "High: Fire" and notes[0]["body"] == f"by {u.id}"
    assert notes[0]["link"] == f"/w/{ws['slug']}/tasks?task=1"
    runs = await api.req("GET", f"{base(ws)}/runs?rule_id={r['id']}", u, 200)
    assert [x["status"] for x in runs["items"]] == ["success"]
    rules = await api.req("GET", f"{base(ws)}/rules", u, 200)
    assert rules[0]["last_run_status"] == "success"


async def test_disabled_rule_does_not_run(api, make_user, dispatcher, engine, migrated_dsn):
    u = await make_user("dis")
    ws = await api.create_workspace(u)
    r = await api.req("POST", f"{base(ws)}/rules", u, 201, json=rule_body(enabled=False))
    await emit(engine, ws, u.id, {"priority": "high", "title": "X"})
    await dispatcher.drain()
    assert await notifications(migrated_dsn, u.id, ws["id"]) == []
    await api.req("PATCH", f"{base(ws)}/rules/{r['id']}", u, 200, json={"enabled": True})
    await emit(engine, ws, u.id, {"priority": "high", "title": "Y"})
    await dispatcher.drain()
    assert [n["title"] for n in await notifications(migrated_dsn, u.id, ws["id"])] == ["High: Y"]


async def test_failing_action_is_recorded_without_aborting_others(api, make_user, dispatcher, engine, migrated_dsn,
                                                                  extra_actions):
    async def boom(conn, workspace_id, params, ev):
        await conn.exec_driver_sql("select 1/0")   # breaks the savepoint, not the transaction
        return {}

    async def elsewhere(conn, workspace_id, params, ev):
        return {"ok": True}

    extra_actions("automations", "automations.test_boom", boom)
    extra_actions("projects", "projects.test_elsewhere", elsewhere)
    u = await make_user("fail")
    ws = await api.create_workspace(u, modules=[])   # projects NOT enabled
    common = {"condition": {}, "action_params": {}}
    r_fail = await api.req("POST", f"{base(ws)}/rules", u, 201,
                           json=rule_body(name="A fails", action_key="automations.test_boom", **common))
    r_skip = await api.req("POST", f"{base(ws)}/rules", u, 201,
                           json=rule_body(name="B skips", action_key="projects.test_elsewhere", **common))
    r_ok = await api.req("POST", f"{base(ws)}/rules", u, 201, json=rule_body(name="C works", condition={}))
    await emit(engine, ws, u.id, {"priority": "high", "title": "Z"})
    await dispatcher.drain()

    runs = {x["rule_id"]: x for x in (await api.req("GET", f"{base(ws)}/runs", u, 200))["items"]}
    assert runs[r_fail["id"]]["status"] == "failed" and "division by zero" in runs[r_fail["id"]]["error"]
    assert runs[r_skip["id"]]["status"] == "skipped" and runs[r_skip["id"]]["result"]["reason"] == "module_disabled"
    assert runs[r_ok["id"]]["status"] == "success"
    assert len(await notifications(migrated_dsn, u.id, ws["id"])) == 1
    failed = await api.req("GET", f"{base(ws)}/runs?status=failed", u, 200)
    assert [x["rule_id"] for x in failed["items"]] == [r_fail["id"]]
    page = await api.req("GET", f"{base(ws)}/runs?limit=1", u, 200)
    assert page["next_cursor"]
    page2 = await api.req("GET", f"{base(ws)}/runs?limit=1&cursor={page['next_cursor']}", u, 200)
    assert page2["items"][0]["id"] != page["items"][0]["id"]


async def test_depth_limit_stops_loops(api, make_user, dispatcher, engine, migrated_dsn, extra_actions):
    seen: list[int] = []

    async def chain(conn, workspace_id, params, ev):
        seen.append(params["_automation_depth"])
        await publish(conn, "test.happened", {"priority": "high", "_automation_depth": params["_automation_depth"]},
                      workspace_id=workspace_id, actor_id=ev.actor_id)
        return {"depth": params["_automation_depth"]}

    extra_actions("automations", "automations.test_chain", chain)
    u = await make_user("loop")
    ws = await api.create_workspace(u)
    await api.req("POST", f"{base(ws)}/rules", u, 201,
                  json=rule_body(action_key="automations.test_chain", action_params={}))
    await emit(engine, ws, u.id, {"priority": "high"})
    await dispatcher.drain()
    assert seen == [1, 2, 3]
    statuses = [x["status"] for x in (await api.req("GET", f"{base(ws)}/runs", u, 200))["items"]]
    assert sorted(statuses) == ["skipped", "success", "success", "success"]


async def test_notify_recipient_must_belong_to_workspace(api, make_user, dispatcher, engine, migrated_dsn):
    u, stranger = await make_user("rcpt"), await make_user("stranger")
    ws = await api.create_workspace(u)
    await api.req("POST", f"{base(ws)}/rules", u, 201,
                  json=rule_body(condition={}, action_params={"user": str(stranger.id), "title": "Hi"}))
    await emit(engine, ws, u.id, {"title": "x"})
    await dispatcher.drain()
    runs = (await api.req("GET", f"{base(ws)}/runs", u, 200))["items"]
    assert runs[0]["status"] == "failed" and "cannot see" in runs[0]["error"]
    assert await notifications(migrated_dsn, stranger.id, ws["id"]) == []
