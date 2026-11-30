"""Calendar: CRUD, visibility, permissions, the action-item event contract, timeline, search, links."""

import json
import uuid

import asyncpg
import pytest

from modules.calendar.backend.domain import render_ics, resolve_end


@pytest.fixture
async def office(api, make_user):
    mgr, editor, viewer, guest, outsider = [await make_user(n) for n in ("mgr", "editor", "viewer", "guest", "out")]
    org = await api.create_org(mgr, "Calendar Org")
    ws = await api.create_workspace(mgr, "Calendar Office", org_id=org["id"], modules=["calendar", "projects"])
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", mgr, 201,
                      json={"user_id": str(u.id), "role": role})
    gcode = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", mgr, 201,
                           json={"default_role": "guest"}))["code"]
    await api.join(guest, gcode)
    base = f"/api/v1/workspaces/{ws['id']}"
    return {"ws": ws, "base": base, "mgr": mgr, "editor": editor, "viewer": viewer, "guest": guest,
            "outsider": outsider}


def _event(title="Standup", **kw):
    body = {"title": title, "starts_at": "2026-12-01T09:00:00Z", "ends_at": "2026-12-01T09:30:00Z"}
    body.update(kw)
    return body


async def test_event_crud_with_etag_and_range(api, office):
    base, mgr, editor = office["base"], office["mgr"], office["editor"]
    ev = await api.req("POST", f"{base}/calendar/events", editor, 201,
                       json=_event("Sprint review", kind="meeting", location="Room 4",
                                   attendees=[{"user_id": str(mgr.id)}, {"email": "Client@Example.com"}]))
    assert ev["kind"] == "meeting" and ev["created_by"] == str(editor.id)
    assert {a["email"] for a in ev["attendees"]} == {mgr.email, "client@example.com"}
    assert all(a["response"] == "pending" for a in ev["attendees"])

    raw = await api.c.get(f"{base}/calendar/events/{ev['id']}", headers=mgr.headers)
    etag = raw.headers["etag"]
    assert raw.json()["attendee_count"] == 2 and raw.json()["my_response"] == "pending"

    # stale If-Match → 412; fresh → 200 and moving the start keeps the duration
    await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", editor, 412, json={"title": "x"},
                  headers={"If-Match": 'W/"stale"'})
    moved = await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", editor, 200,
                          json={"starts_at": "2026-12-02T10:00:00+05:30", "agenda": "1. Demo\n2. Retro"},
                          headers={"If-Match": etag})
    assert moved["starts_at"].startswith("2026-12-02T04:30:00") and moved["ends_at"].startswith("2026-12-02T05:00:00")
    assert moved["agenda"] == "1. Demo\n2. Retro"

    # end before start and naive timestamps are rejected
    await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", editor, 422, json={"ends_at": "2026-12-01T00:00:00Z"})
    await api.req("POST", f"{base}/calendar/events", editor, 422, json=_event(starts_at="2026-12-01T09:00:00"))
    await api.req("POST", f"{base}/calendar/events", editor, 422,
                  json=_event(starts_at="2026-12-01T10:00:00Z", ends_at="2026-12-01T09:00:00Z"))

    # default duration, all-day, range filters
    other = await api.req("POST", f"{base}/calendar/events", editor, 201,
                          json={"title": "Holiday", "starts_at": "2026-12-25T00:00:00Z", "all_day": True})
    assert other["ends_at"].startswith("2026-12-26T00:00:00")
    dec2 = await api.req("GET", f"{base}/calendar/events?start=2026-12-02T00:00:00Z&end=2026-12-03T00:00:00Z", mgr, 200)
    assert [e["title"] for e in dec2["items"]] == ["Sprint review"]
    dec = await api.req("GET", f"{base}/calendar/events?start=2026-12-01T00:00:00Z&end=2027-01-01T00:00:00Z", mgr, 200)
    assert [e["title"] for e in dec["items"]] == ["Sprint review", "Holiday"]
    page1 = await api.req("GET", f"{base}/calendar/events?limit=1", mgr, 200)
    assert page1["next_cursor"]
    page2 = await api.req("GET", f"{base}/calendar/events?limit=1&cursor={page1['next_cursor']}", mgr, 200)
    assert page2["items"][0]["title"] == "Holiday"
    meetings = await api.req("GET", f"{base}/calendar/events?kind=meeting", mgr, 200)
    assert [e["title"] for e in meetings["items"]] == ["Sprint review"]
    mine = await api.req("GET", f"{base}/calendar/events?mine=true", mgr, 200)
    assert [e["title"] for e in mine["items"]] == ["Sprint review"]  # invited, not creator of Holiday

    # attendee answers for themself; idempotent create replays
    att = next(a for a in ev["attendees"] if a["user_id"] == str(mgr.id))
    answered = await api.req("PATCH", f"{base}/calendar/events/{ev['id']}/attendees/{att['id']}", mgr, 200,
                             json={"response": "accepted"})
    assert next(a for a in answered["attendees"] if a["id"] == att["id"])["response"] == "accepted"
    key = {"Idempotency-Key": str(uuid.uuid4())}
    a1 = await api.req("POST", f"{base}/calendar/events", editor, 201, json=_event("Once"), headers=key)
    a2 = await api.req("POST", f"{base}/calendar/events", editor, 201, json=_event("Once"), headers=key)
    assert a1["id"] == a2["id"]

    await api.req("DELETE", f"{base}/calendar/events/{ev['id']}", editor, 204)
    await api.req("GET", f"{base}/calendar/events/{ev['id']}", mgr, 404)


async def test_ics_export(api, office):
    base, mgr = office["base"], office["mgr"]
    ev = await api.req("POST", f"{base}/calendar/events", mgr, 201,
                       json=_event("Dentist, checkup; yearly", location="Main St",
                                   attendees=[{"email": "doc@example.com"}]))
    r = await api.c.get(f"{base}/calendar/events/{ev['id']}.ics", headers=mgr.headers)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    assert "SUMMARY:Dentist\\, checkup\\; yearly" in r.text
    assert "DTSTART:20261201T090000Z" in r.text and "mailto:doc@example.com" in r.text
    r = await api.c.get(f"{base}/calendar/events/{ev['id']}.ics", headers=office["outsider"].headers)
    assert r.status_code == 404


def test_domain_rules():
    from datetime import UTC, datetime

    start = datetime(2026, 12, 1, 9, tzinfo=UTC)
    assert resolve_end(start, None, False) == datetime(2026, 12, 1, 10, tzinfo=UTC)
    with pytest.raises(ValueError):
        resolve_end(start, datetime(2026, 11, 30, tzinfo=UTC), False)
    ics = render_ics({"id": uuid.uuid4(), "title": "A" * 100, "updated_at": start, "starts_at": start, "ends_at": start,
                      "all_day": True, "description": "", "agenda": "x", "location": ""}, [])
    assert "DTSTART;VALUE=DATE:20261201" in ics and "DTEND;VALUE=DATE:20261202" in ics
    assert all(len(line.encode()) <= 75 for line in ics.split("\r\n"))


async def test_permissions_viewer_outsider_and_guest_scoping(api, office):
    base, mgr, viewer, guest, outsider = (office[k] for k in ("base", "mgr", "viewer", "guest", "outsider"))
    p = await api.req("POST", f"{base}/projects", mgr, 201, json={"name": "Guest Project"})
    q = await api.req("POST", f"{base}/projects", mgr, 201, json={"name": "Hidden Project"})
    await api.req("POST", f"{base}/projects/{p['id']}/members", mgr, 201,
                  json={"user_id": str(guest.id), "role": "contributor"})
    ws_ev = await api.req("POST", f"{base}/calendar/events", mgr, 201, json=_event("All hands"))
    p_ev = await api.req("POST", f"{base}/calendar/events", mgr, 201, json=_event("Project sync", project_id=p["id"]))
    q_ev = await api.req("POST", f"{base}/calendar/events", mgr, 201, json=_event("Secret sync", project_id=q["id"]))

    # viewer reads workspace events but cannot write
    seen = await api.req("GET", f"{base}/calendar/events", viewer, 200)
    assert "All hands" in [e["title"] for e in seen["items"]]
    await api.req("POST", f"{base}/calendar/events", viewer, 403, json=_event())
    await api.req("PATCH", f"{base}/calendar/events/{ws_ev['id']}", viewer, 403, json={"title": "Nope"})
    await api.req("DELETE", f"{base}/calendar/events/{ws_ev['id']}", viewer, 403)

    # outsider sees nothing at all
    await api.req("GET", f"{base}/calendar/events", outsider, 404)
    await api.req("GET", f"{base}/calendar/events/{ws_ev['id']}", outsider, 404)
    await api.req("POST", f"{base}/calendar/events", outsider, 404, json=_event())

    # guest only sees and edits inside their project
    theirs = await api.req("GET", f"{base}/calendar/events", guest, 200)
    assert [e["title"] for e in theirs["items"]] == ["Project sync"]
    await api.req("GET", f"{base}/calendar/events/{ws_ev['id']}", guest, 404)
    await api.req("GET", f"{base}/calendar/events/{q_ev['id']}", guest, 404)
    await api.req("GET", f"{base}/calendar/events/{p_ev['id']}", guest, 200)
    await api.req("POST", f"{base}/calendar/events", guest, 404, json=_event("Workspace level"))
    await api.req("POST", f"{base}/calendar/events", guest, 201, json=_event("Guest event", project_id=p["id"]))
    await api.req("GET", f"{base}/calendar/events?project_id={q['id']}", guest, 404)
    # cannot move an event into a project they do not belong to
    await api.req("PATCH", f"{base}/calendar/events/{p_ev['id']}", guest, 404, json={"project_id": q["id"]})

    # search + links respect the same visibility
    found = await api.req("GET", f"/api/v1/search?q=sync&workspace_id={office['ws']['id']}", guest, 200)
    assert {r["title"] for r in found if r["type"] == "event"} == {"Project sync"}
    found = await api.req("GET", f"/api/v1/search?q=sync&workspace_id={office['ws']['id']}&types=event", mgr, 200)
    assert {r["title"] for r in found} == {"Project sync", "Secret sync"}
    assert found[0]["path"].startswith("calendar?event=")
    await api.req("POST", f"{base}/links", mgr, 201, json={"source_type": "event", "source_id": q_ev["id"],
                                                            "target_type": "event", "target_id": ws_ev["id"]})
    links = await api.req("GET", f"{base}/links?entity_type=event&entity_id={ws_ev['id']}", mgr, 200)
    assert [lk["entity"]["title"] for lk in links] == ["Secret sync"]
    links = await api.req("GET", f"{base}/links?entity_type=event&entity_id={ws_ev['id']}", viewer, 200)
    assert links == [] or all(lk["entity"] is None for lk in links)


async def test_module_disabled_guard(api, make_user):
    u = await make_user("solo")
    ws = await api.create_workspace(u, "No Calendar", modules=[])
    r = await api.c.get(f"/api/v1/workspaces/{ws['id']}/calendar/events", headers=u.headers)
    assert r.status_code == 404 and r.json()["type"].endswith("module-disabled")
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/calendar", u, 200, json={"enabled": True})
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/calendar/events", u, 200)


async def test_action_item_writes_exactly_one_outbox_event(api, office, migrated_dsn):
    base, mgr, editor, viewer = office["base"], office["mgr"], office["editor"], office["viewer"]
    p = await api.req("POST", f"{base}/projects", mgr, 201, json={"name": "Meeting Project"})
    await api.req("POST", f"{base}/projects/{p['id']}/members", mgr, 201,
                  json={"user_id": str(editor.id), "role": "contributor"})
    meeting = await api.req("POST", f"{base}/calendar/events", mgr, 201,
                            json=_event("Planning", kind="meeting", project_id=p["id"]))
    plain = await api.req("POST", f"{base}/calendar/events", mgr, 201, json=_event("Lunch"))
    await api.req("POST", f"{base}/calendar/events/{plain['id']}/action-items", mgr, 422, json={"title": "x"})
    await api.req("POST", f"{base}/calendar/events/{meeting['id']}/action-items", viewer, 404, json={"title": "x"})
    await api.req("POST", f"{base}/calendar/events/{meeting['id']}/action-items", mgr, 422,
                  json={"title": "x", "assignee_id": str(viewer.id)})  # viewer is not on the project

    item = await api.req("POST", f"{base}/calendar/events/{meeting['id']}/action-items", mgr, 201,
                         json={"title": "Send the proposal", "assignee_id": str(editor.id), "due_date": "2026-12-05"})
    assert item["assignee_id"] == str(editor.id) and item["due_date"] == "2026-12-05"

    conn = await asyncpg.connect(migrated_dsn)
    try:
        rows = await conn.fetch(
            "select type, version, workspace_id, actor_id, payload from core.outbox "
            "where type = 'meeting.action_item_created' and payload->>'meeting_id' = $1", meeting["id"])
    finally:
        await conn.close()
    assert len(rows) == 1
    row = rows[0]
    assert row["version"] == 1 and str(row["workspace_id"]) == office["ws"]["id"] and row["actor_id"] == mgr.id
    assert json.loads(row["payload"]) == {
        "item_id": item["id"], "meeting_id": meeting["id"], "title": "Send the proposal",
        "assignee_id": str(editor.id), "due_date": "2026-12-05", "project_id": p["id"],
        "path": f"calendar?event={meeting['id']}",
    }

    second = await api.req("POST", f"{base}/calendar/events/{meeting['id']}/action-items", mgr, 201,
                           json={"title": "Book a room"})
    detail = await api.req("GET", f"{base}/calendar/events/{meeting['id']}", mgr, 200)
    assert [i["title"] for i in detail["action_items"]] == ["Send the proposal", "Book a room"]
    assert detail["action_items"][0]["assignee_name"]
    await api.req("DELETE", f"{base}/calendar/events/{meeting['id']}/action-items/{second['id']}", mgr, 204)


async def test_events_reach_timeline_and_purge(api, office, dispatcher, migrated_dsn):
    base, mgr = office["base"], office["mgr"]
    ev = await api.req("POST", f"{base}/calendar/events", mgr, 201, json=_event("Board meeting", kind="meeting"))
    await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", mgr, 200, json={"location": "HQ"})
    await api.req("POST", f"{base}/calendar/events/{ev['id']}/action-items", mgr, 201, json={"title": "Minutes"})
    await dispatcher.drain()
    tl = await api.req("GET", f"{base}/timeline?entity_type=event&entity_id={ev['id']}", mgr, 200)
    summaries = {e["summary"]: e for e in tl["items"]}
    assert "created event “Board meeting”" in summaries and "updated event “Board meeting”" in summaries
    assert summaries["created event “Board meeting”"]["path"] == f"calendar?event={ev['id']}"
    tl = await api.req("GET", f"{base}/timeline?entity_type=meeting&entity_id={ev['id']}", mgr, 200)
    assert len(tl["items"]) == 1

    ws_id = office["ws"]["id"]
    await api.req("PUT", f"/api/v1/workspaces/{ws_id}/modules/calendar", mgr, 200, json={"enabled": False})
    await api.req("POST", f"/api/v1/workspaces/{ws_id}/modules/calendar/purge", mgr, 204, json={"confirm": "calendar"})
    conn = await asyncpg.connect(migrated_dsn)
    try:
        left = await conn.fetchval("select count(*) from calendar.events where workspace_id = $1", uuid.UUID(ws_id))
    finally:
        await conn.close()
    assert left == 0


async def test_list_items_carry_etag_for_drag_updates(api, office):
    """The time grid moves/resizes events straight from the list, so each item carries its ETag."""
    base, editor = office["base"], office["editor"]
    ev = await api.req("POST", f"{base}/calendar/events", editor, 201, json=_event("Focus block"))
    day = f"{base}/calendar/events?start=2026-12-01T00:00:00Z&end=2026-12-02T00:00:00Z"
    item = next(e for e in (await api.req("GET", day, editor, 200))["items"] if e["id"] == ev["id"])
    raw = await api.c.get(f"{base}/calendar/events/{ev['id']}", headers=editor.headers)
    assert item["etag"] and item["etag"] == raw.headers["etag"] == raw.json()["etag"]

    # resize (new end only) with the list's ETag succeeds and returns a fresh one
    resized = await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", editor, 200,
                            json={"ends_at": "2026-12-01T10:15:00Z"}, headers={"If-Match": item["etag"]})
    assert resized["ends_at"].startswith("2026-12-01T10:15:00") and resized["etag"] != item["etag"]
    # a second drag based on the stale list version is rejected (lost-update protection)
    await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", editor, 412,
                  json={"starts_at": "2026-12-01T11:00:00Z", "ends_at": "2026-12-01T12:00:00Z"},
                  headers={"If-Match": item["etag"]})
    # moving with the fresh ETag across days works
    moved = await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", editor, 200,
                          json={"starts_at": "2026-12-03T11:00:00Z", "ends_at": "2026-12-03T12:15:00Z"},
                          headers={"If-Match": resized["etag"]})
    assert moved["starts_at"].startswith("2026-12-03T11:00:00")
    # viewers cannot move events
    await api.req("PATCH", f"{base}/calendar/events/{ev['id']}", office["viewer"], 403,
                  json={"starts_at": "2026-12-04T11:00:00Z"})
