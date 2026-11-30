"""Notes: CRUD, content safety, slugs + redirects, per-user favourites, full-text search, permissions."""

import json
import uuid

import asyncpg
import pytest

from modules.notes.backend.domain import UnsafeContent, sanitize_doc


def doc(*paras, marks=None):
    return {"type": "doc", "content": [
        {"type": "paragraph", "content": [{"type": "text", "text": p, **({"marks": marks} if marks else {})}]}
        for p in paras
    ]}


@pytest.fixture
async def office(api, make_user):
    mgr, editor, viewer, guest, outsider = [await make_user(n) for n in ("mgr", "editor", "viewer", "guest", "out")]
    org = await api.create_org(mgr, "Notes Org")
    ws = await api.create_workspace(mgr, "Notes Office", org_id=org["id"], modules=["notes", "projects"])
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", mgr, 201,
                      json={"user_id": str(u.id), "role": role})
    gcode = (await api.req("POST", f"/api/v1/organisations/{org['id']}/join-codes", mgr, 201,
                           json={"default_role": "guest"}))["code"]
    await api.join(guest, gcode)
    return {"ws": ws, "base": f"/api/v1/workspaces/{ws['id']}", "mgr": mgr, "editor": editor, "viewer": viewer,
            "guest": guest, "outsider": outsider}


def test_sanitize_allow_list_and_plain_text():
    content = {"type": "doc", "content": [
        {"type": "heading", "attrs": {"level": 2, "onclick": "x"}, "content": [{"type": "text", "text": "Plan"}]},
        {"type": "bulletList", "content": [{"type": "listItem", "content": [
            {"type": "paragraph", "content": [
                {"type": "text", "text": "Read ", "marks": [{"type": "bold"}]},
                {"type": "text", "text": "docs", "marks": [{"type": "link", "attrs": {
                    "href": "https://example.com", "target": "_blank", "class": "evil", "style": "x"}}]},
            ]}]}]},
        {"type": "codeBlock", "attrs": {"language": "python"}, "content": [{"type": "text", "text": "print(1)"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": "a"}, {"type": "hardBreak"}, {"type": "text", "text": "b"}]},
    ]}
    clean, plain = sanitize_doc(content)
    assert clean["content"][0]["attrs"] == {"level": 2}
    link = clean["content"][1]["content"][0]["content"][0]["content"][1]["marks"][0]
    assert link == {"type": "link", "attrs": {"href": "https://example.com"}}
    assert plain == "Plan\nRead docs\nprint(1)\na\nb"
    for bad in (
        {"type": "doc", "content": [{"type": "script", "content": [{"type": "text", "text": "x"}]}]},
        {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [
            {"type": "link", "attrs": {"href": "javascript:alert(1)"}}]}]}]},
        {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [
            {"type": "link", "attrs": {"href": " jav\tascript:alert(1)"}}]}]}]},
        {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [
            {"type": "textStyle"}]}]}]},
        {"type": "doc", "content": [{"type": "image", "attrs": {"src": "x"}}]},
        {"type": "paragraph"},
        {"type": "doc", "content": [{"type": "doc"}]},
        {"type": "doc", "content": "<p>html</p>"},
        {"type": "doc", "content": [{"type": "heading", "attrs": {"level": 9}}]},
    ):
        with pytest.raises(UnsafeContent):
            sanitize_doc(bad)
    assert sanitize_doc({"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "m", "marks": [
        {"type": "link", "attrs": {"href": "mailto:a@b.co"}}]}]}]})[1] == "m"


def test_sanitize_block_editor_nodes():
    content = {"type": "doc", "content": [
        {"type": "taskList", "content": [
            {"type": "taskItem", "attrs": {"checked": True, "data-x": "1"}, "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "Done"}]}]},
            {"type": "taskItem", "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "Todo", "marks": [
                    {"type": "highlight", "attrs": {"color": "red"}}, {"type": "underline"}]}]}]},
        ]},
        {"type": "details", "attrs": {"open": False}, "content": [
            {"type": "detailsSummary", "content": [{"type": "text", "text": "More"}]},
            {"type": "detailsContent", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Hidden"}]}]},
        ]},
        {"type": "callout", "attrs": {"style": "x"}, "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "Heads up"}]}]},
        {"type": "horizontalRule"},
    ]}
    clean, plain = sanitize_doc(content)
    tasks = clean["content"][0]["content"]
    assert tasks[0]["attrs"] == {"checked": True} and "attrs" not in tasks[1]
    assert tasks[1]["content"][0]["content"][0]["marks"] == [{"type": "highlight"}, {"type": "underline"}]
    assert clean["content"][1]["attrs"] == {"open": False}
    assert "attrs" not in clean["content"][2]
    assert plain == "Done\nTodo\nMore\nHidden\nHeads up"
    for bad in (
        {"type": "doc", "content": [{"type": "taskList", "content": [{"type": "taskItem", "attrs": {"checked": "yes"}}]}]},
        {"type": "doc", "content": [{"type": "taskItem", "content": [{"type": "paragraph"}]}]},
        {"type": "doc", "content": [{"type": "bulletList", "content": [{"type": "taskItem"}]}]},
        {"type": "doc", "content": [{"type": "detailsSummary"}]},
        {"type": "doc", "content": [{"type": "details", "attrs": {"open": 1}}]},
        {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "listItem"}]}]},
    ):
        with pytest.raises(UnsafeContent):
            sanitize_doc(bad)


async def test_block_nodes_round_trip(api, office):
    base, editor = office["base"], office["editor"]
    body = {"type": "doc", "content": [
        {"type": "taskList", "content": [{"type": "taskItem", "attrs": {"checked": False}, "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "Call the plumber"}]}]}]},
        {"type": "callout", "content": [{"type": "paragraph", "content": [
            {"type": "text", "text": "Remember", "marks": [{"type": "highlight"}]}]}]},
    ]}
    n = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Blocks", "content": body})
    assert n["content"] == body and n["excerpt"] == "Call the plumber Remember"
    hit = await api.req("GET", f"{base}/notes?q=plumber", editor, 200)
    assert [x["id"] for x in hit["items"]] == [n["id"]]


async def test_note_crud_etag_and_events(api, office, migrated_dsn, dispatcher):
    base, editor, mgr = office["base"], office["editor"], office["mgr"]
    n = await api.req("POST", f"{base}/notes", editor, 201,
                      json={"title": "Q4 Planning", "content": doc("Ship the onboarding revamp"), "tags": ["#Plans", "q4", "q4"]})
    assert n["slug"] == "q4-planning" and n["tags"] == ["plans", "q4"] and n["excerpt"] == "Ship the onboarding revamp"
    dup = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Q4 Planning"})
    assert dup["slug"].startswith("q4-planning-") and len(dup["slug"]) == len("q4-planning-") + 4
    untitled = await api.req("POST", f"{base}/notes", editor, 201, json={})
    assert untitled["slug"].startswith("untitled") and untitled["content"] == {"type": "doc", "content": []}

    raw = await api.c.get(f"{base}/notes/{n['id']}", headers=mgr.headers)
    etag = raw.headers["etag"]
    saved = await api.req("PATCH", f"{base}/notes/{n['id']}", editor, 200,
                          json={"title": "Q4 Plan (final)", "content": doc("Ship it", "Then rest")}, headers={"If-Match": etag})
    assert saved["slug"] == "q4-planning"  # rename keeps the slug
    await api.req("PATCH", f"{base}/notes/{n['id']}", mgr, 412, json={"title": "Lost update"}, headers={"If-Match": etag})
    # quick follow-up autosaves by the same editor
    for i in range(3):
        await api.req("PATCH", f"{base}/notes/{n['id']}", editor, 200, json={"content": doc(f"draft {i}")})
    await api.req("PATCH", f"{base}/notes/{n['id']}", mgr, 200, json={"tags": ["q4"]})

    conn = await asyncpg.connect(migrated_dsn)
    try:
        rows = await conn.fetch("select type, payload from core.outbox where payload->>'note_id' = $1 order by occurred_at",
                                n["id"])
    finally:
        await conn.close()
    types = [r["type"] for r in rows]
    assert types[0] == "note.created" and types.count("note.created") == 1
    # one update event per save at most, coalesced for the editor's burst; the manager's edit is its own event
    assert 1 <= types.count("note.updated") <= 2
    last = json.loads(rows[-1]["payload"])
    assert last["path"] == "notes/q4-planning" and last["title"] == "Q4 Plan (final)" and "tags" in last["changed"]

    await dispatcher.drain()
    tl = await api.req("GET", f"{base}/timeline?entity_type=note&entity_id={n['id']}", mgr, 200)
    assert "created note “Q4 Planning”" in [e["summary"] for e in tl["items"]]

    await api.req("DELETE", f"{base}/notes/{n['id']}", editor, 204)
    await api.req("GET", f"{base}/notes/{n['id']}", mgr, 404)


async def test_unsafe_content_rejected(api, office):
    base, editor = office["base"], office["editor"]
    script = {"type": "doc", "content": [{"type": "script", "content": [{"type": "text", "text": "alert(1)"}]}]}
    js_link = doc("click", marks=[{"type": "link", "attrs": {"href": "javascript:alert(1)"}}])
    for bad in (script, js_link, {"type": "doc", "content": [{"type": "paragraph", "attrs": {}, "content": [
            {"type": "html", "text": "<img src=x onerror=alert(1)>"}]}]}):
        r = await api.c.post(f"{base}/notes", headers=editor.headers, json={"title": "Bad", "content": bad})
        assert r.status_code == 422, r.text
    n = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Good", "content": doc("ok")})
    await api.req("PATCH", f"{base}/notes/{n['id']}", editor, 422, json={"content": js_link})
    await api.req("POST", f"{base}/notes", editor, 422, json={"title": "Html", "content": "<p>hi</p>"})


async def test_slug_change_redirects(api, office):
    base, editor, viewer = office["base"], office["editor"], office["viewer"]
    n = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Meeting notes"})
    other = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Other"})
    await api.req("PATCH", f"{base}/notes/{n['id']}", editor, 422, json={"slug": "Not A Slug!"})
    await api.req("PATCH", f"{base}/notes/{n['id']}", editor, 422, json={"slug": "new"})
    await api.req("PATCH", f"{base}/notes/{n['id']}", editor, 409, json={"slug": other["slug"]})
    moved = await api.req("PATCH", f"{base}/notes/{n['id']}", editor, 200, json={"slug": "standup-2026"})
    assert moved["slug"] == "standup-2026"
    old = await api.req("GET", f"{base}/notes/by-slug/meeting-notes", viewer, 200)
    assert old["redirected"] is True and old["slug"] == "standup-2026" and old["id"] == n["id"]
    new = await api.req("GET", f"{base}/notes/by-slug/standup-2026", viewer, 200)
    assert new["redirected"] is False
    await api.req("GET", f"{base}/notes/by-slug/nothing-here", viewer, 404)
    found = await api.req("GET", f"/api/v1/search?q=Meeting&workspace_id={office['ws']['id']}&types=note", viewer, 200)
    assert found[0]["path"] == "notes/standup-2026"


async def test_favourites_are_per_user(api, office):
    base, editor, mgr = office["base"], office["editor"], office["mgr"]
    a = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Alpha"})
    b = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Beta"})
    await api.req("PUT", f"{base}/notes/{a['id']}/favourite", editor, 200)
    await api.req("PUT", f"{base}/notes/{a['id']}/favourite", editor, 200)  # idempotent
    await api.req("PUT", f"{base}/notes/{b['id']}/favourite", mgr, 200)
    mine = await api.req("GET", f"{base}/notes?favourites=true", editor, 200)
    assert [x["title"] for x in mine["items"]] == ["Alpha"]
    theirs = await api.req("GET", f"{base}/notes?favourites=true", mgr, 200)
    assert [x["title"] for x in theirs["items"]] == ["Beta"]
    assert (await api.req("GET", f"{base}/notes/{a['id']}", mgr, 200))["is_favourite"] is False
    assert (await api.req("GET", f"{base}/notes/{a['id']}", editor, 200))["is_favourite"] is True
    await api.req("DELETE", f"{base}/notes/{a['id']}/favourite", editor, 200)
    assert (await api.req("GET", f"{base}/notes?favourites=true", editor, 200))["items"] == []


async def test_full_text_search_finds_body_text(api, office):
    base, editor, viewer = office["base"], office["editor"], office["viewer"]
    await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Groceries", "content": doc("Buy mangoes and jaggery")})
    await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Travel", "content": doc("Book trains to Mysuru")})
    hit = await api.req("GET", f"{base}/notes?q=mango", viewer, 200)  # stemming: mango ~ mangoes
    assert [x["title"] for x in hit["items"]] == ["Groceries"]
    hit = await api.req("GET", f"{base}/notes?q=%22book%20trains%22", viewer, 200)
    assert [x["title"] for x in hit["items"]] == ["Travel"]
    assert (await api.req("GET", f"{base}/notes?q=mangoes%20-jaggery", viewer, 200))["items"] == []
    tagged = await api.req("POST", f"{base}/notes", editor, 201, json={"title": "Tagged", "tags": ["idea"]})
    assert [x["id"] for x in (await api.req("GET", f"{base}/notes?tag=idea", viewer, 200))["items"]] == [tagged["id"]]
    assert {"tag": "idea", "count": 1} in await api.req("GET", f"{base}/notes/tags", viewer, 200)
    page1 = await api.req("GET", f"{base}/notes?limit=2", viewer, 200)
    page2 = await api.req("GET", f"{base}/notes?limit=2&cursor={page1['next_cursor']}", viewer, 200)
    assert len(page1["items"]) == 2 and len(page2["items"]) == 1
    found = await api.req("GET", f"/api/v1/search?q=jaggery&workspace_id={office['ws']['id']}", viewer, 200)
    assert [r["title"] for r in found if r["type"] == "note"] == ["Groceries"]


async def test_permissions_and_guard(api, office, make_user):
    base, mgr, viewer, guest, outsider = (office[k] for k in ("base", "mgr", "viewer", "guest", "outsider"))
    p = await api.req("POST", f"{base}/projects", mgr, 201, json={"name": "Guest Notes Project"})
    q = await api.req("POST", f"{base}/projects", mgr, 201, json={"name": "Private Notes Project"})
    await api.req("POST", f"{base}/projects/{p['id']}/members", mgr, 201, json={"user_id": str(guest.id), "role": "contributor"})
    ws_note = await api.req("POST", f"{base}/notes", mgr, 201, json={"title": "Workspace handbook"})
    p_note = await api.req("POST", f"{base}/notes", mgr, 201, json={"title": "Project brief", "project_id": p["id"]})
    q_note = await api.req("POST", f"{base}/notes", mgr, 201, json={"title": "Secret brief", "project_id": q["id"]})

    await api.req("GET", f"{base}/notes/{ws_note['id']}", viewer, 200)
    await api.req("POST", f"{base}/notes", viewer, 403, json={"title": "No"})
    await api.req("PATCH", f"{base}/notes/{ws_note['id']}", viewer, 403, json={"title": "No"})
    await api.req("DELETE", f"{base}/notes/{ws_note['id']}", viewer, 403)
    await api.req("PUT", f"{base}/notes/{ws_note['id']}/favourite", viewer, 200)  # reading is enough to star

    await api.req("GET", f"{base}/notes", outsider, 404)
    await api.req("GET", f"{base}/notes/{ws_note['id']}", outsider, 404)

    seen = await api.req("GET", f"{base}/notes", guest, 200)
    assert [x["title"] for x in seen["items"]] == ["Project brief"]
    await api.req("GET", f"{base}/notes/{ws_note['id']}", guest, 404)
    await api.req("GET", f"{base}/notes/by-slug/{q_note['slug']}", guest, 404)
    await api.req("GET", f"{base}/notes/{p_note['id']}", guest, 200)
    await api.req("POST", f"{base}/notes", guest, 404, json={"title": "Workspace level"})
    await api.req("POST", f"{base}/notes", guest, 201, json={"title": "Guest note", "project_id": p["id"]})
    found = await api.req("GET", f"/api/v1/search?q=brief&workspace_id={office['ws']['id']}", guest, 200)
    assert {r["title"] for r in found if r["type"] == "note"} == {"Project brief"}
    await api.req("POST", f"{base}/links", mgr, 201, json={"source_type": "note", "source_id": ws_note["id"],
                                                            "target_type": "note", "target_id": q_note["id"]})
    links = await api.req("GET", f"{base}/links?entity_type=note&entity_id={ws_note['id']}", mgr, 200)
    assert [lk["entity"]["title"] for lk in links] == ["Secret brief"]

    u = await make_user("solo")
    ws = await api.create_workspace(u, "No Notes", modules=[])
    r = await api.c.get(f"/api/v1/workspaces/{ws['id']}/notes", headers=u.headers)
    assert r.status_code == 404 and r.json()["type"].endswith("module-disabled")


async def test_purge_removes_notes(api, office, migrated_dsn):
    base, mgr, ws_id = office["base"], office["mgr"], office["ws"]["id"]
    n = await api.req("POST", f"{base}/notes", mgr, 201, json={"title": "Temp", "tags": ["x"]})
    await api.req("PUT", f"{base}/notes/{n['id']}/favourite", mgr, 200)
    await api.req("PUT", f"/api/v1/workspaces/{ws_id}/modules/notes", mgr, 200, json={"enabled": False})
    await api.req("POST", f"/api/v1/workspaces/{ws_id}/modules/notes/purge", mgr, 204, json={"confirm": "notes"})
    conn = await asyncpg.connect(migrated_dsn)
    try:
        assert await conn.fetchval("select count(*) from notes.notes where workspace_id = $1", uuid.UUID(ws_id)) == 0
    finally:
        await conn.close()
