"""Documents: upload validation, pending → ready flow, signed downloads, folders, visibility, guard."""

from aayama_api.sdk import get_storage
from modules.documents.backend.domain import would_create_cycle


def test_cycle_rule():
    import uuid

    a, b = uuid.uuid4(), uuid.uuid4()
    assert would_create_cycle(a, a, [a])
    assert would_create_cycle(a, b, [b, a])
    assert not would_create_cycle(a, b, [b])
    assert not would_create_cycle(a, None, [])


async def _office(api, make_user, dispatcher=None):
    owner, member, viewer = await make_user("own"), await make_user("mem"), await make_user("vw")
    org = await api.create_org(owner, "Docs Org")
    ws = await api.create_workspace(owner, "Docs Office", org_id=org["id"], modules=["projects", "documents"])
    for u, role in ((member, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    return owner, member, viewer, ws


def _upload(name="report.pdf", mime="application/pdf", size=1234, **kw):
    return {"name": name, "mime_type": mime, "size_bytes": size, **kw}


async def test_upload_validation(api, make_user):
    owner, _, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/documents"
    r = await api.req("POST", f"{base}/uploads", owner, 422, json=_upload("x.exe", "application/x-msdownload"))
    assert "not allowed" in r["detail"]
    r = await api.req("POST", f"{base}/uploads", owner, 422, json=_upload(size=25 * 1024 * 1024 + 1))
    assert "MB" in r["detail"]
    await api.req("POST", f"{base}/uploads", owner, 422, json=_upload(size=0))


async def test_pending_to_ready_flow_and_download(api, make_user, dispatcher):
    owner, member, viewer, ws = await _office(api, make_user)
    outsider = await make_user("out")
    base = f"/api/v1/workspaces/{ws['id']}/documents"
    ticket = await api.req("POST", f"{base}/uploads", member, 201, json=_upload())
    doc = ticket["document"]
    assert doc["status"] == "pending" and doc["scan_status"] == "skipped"
    assert ticket["upload"]["url"].startswith("memory://documents/")
    assert ticket["upload"]["path"].startswith(f"{ws['id']}/documents/")

    # pending files are not listed, not downloadable, and invisible to others
    listing = await api.req("GET", base, owner, 200)
    assert doc["id"] not in [d["id"] for d in listing["items"]]
    await api.req("GET", f"{base}/{doc['id']}", owner, 404)
    await api.req("GET", f"{base}/{doc['id']}/download", member, 409)
    await api.req("POST", f"{base}/{doc['id']}/complete", owner, 404)  # only the uploader completes

    ready = await api.req("POST", f"{base}/{doc['id']}/complete", member, 200)
    assert ready["status"] == "ready"
    again = await api.req("POST", f"{base}/{doc['id']}/complete", member, 200)  # idempotent
    assert again["status"] == "ready"
    await dispatcher.drain()
    tl = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", owner, 200)
    uploaded = [e for e in tl["items"] if e["event_type"] == "document.uploaded@1"]
    assert len(uploaded) == 1 and uploaded[0]["path"] == f"documents?doc={doc['id']}"

    listing = await api.req("GET", base, viewer, 200)
    assert [d["id"] for d in listing["items"]] == [doc["id"]]
    link = await api.req("GET", f"{base}/{doc['id']}/download", viewer, 200)
    assert link["expires_in"] == 300 and "expires=300" in link["url"]
    await api.req("GET", f"{base}/{doc['id']}/download", outsider, 404)

    # viewers read but cannot write
    await api.req("POST", f"{base}/uploads", viewer, 403, json=_upload())
    await api.req("DELETE", f"{base}/{doc['id']}", viewer, 403)

    # search + linkable
    found = await api.req("GET", "/api/v1/search", viewer, 200, params={"q": "report", "workspace_id": ws["id"]})
    assert any(f["type"] == "document" and f["id"] == doc["id"] for f in found)

    await api.req("DELETE", f"{base}/{doc['id']}", member, 204)
    await api.req("GET", f"{base}/{doc['id']}", owner, 404)
    await dispatcher.drain()
    tl = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/timeline", owner, 200)
    assert any(e["event_type"] == "document.deleted@1" for e in tl["items"])


async def test_project_documents_only_for_project_members(api, make_user):
    owner, member, _, ws = await _office(api, make_user)
    project = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Secret"})
    base = f"/api/v1/workspaces/{ws['id']}/documents"
    ticket = await api.req("POST", f"{base}/uploads", owner, 201,
                           json=_upload("plan.png", "image/png", project_id=project["id"]))
    await api.req("POST", f"{base}/{ticket['document']['id']}/complete", owner, 200)
    mine = await api.req("GET", base, owner, 200, params={"project_id": project["id"]})
    assert len(mine["items"]) == 1
    await api.req("GET", base, member, 404, params={"project_id": project["id"]})
    await api.req("GET", f"{base}/{ticket['document']['id']}/download", member, 404)
    recent = await api.req("GET", f"{base}/recent", member, 200)
    assert ticket["document"]["id"] not in [d["id"] for d in recent]
    found = await api.req("GET", "/api/v1/search", member, 200, params={"q": "plan", "workspace_id": ws["id"]})
    assert not any(f["type"] == "document" for f in found)


async def test_folders_rename_move_and_cycles(api, make_user):
    owner, _, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/documents"
    a = await api.req("POST", f"{base}/folders", owner, 201, json={"name": "A"})
    b = await api.req("POST", f"{base}/folders", owner, 201, json={"name": "B", "parent_id": a["id"]})
    c = await api.req("POST", f"{base}/folders", owner, 201, json={"name": "C", "parent_id": b["id"]})
    await api.req("POST", f"{base}/folders", owner, 409, json={"name": "a"})  # unique among siblings

    r = await api.req("PATCH", f"{base}/folders/{a['id']}", owner, 422, json={"parent_id": c["id"]})
    assert "subfolders" in r["detail"]
    await api.req("PATCH", f"{base}/folders/{a['id']}", owner, 422, json={"parent_id": a["id"]})
    moved = await api.req("PATCH", f"{base}/folders/{c['id']}", owner, 200, json={"parent_id": None, "name": "C2"})
    assert moved["parent_id"] is None and moved["name"] == "C2"

    ticket = await api.req("POST", f"{base}/uploads", owner, 201, json=_upload("notes.txt", "text/plain",
                                                                                folder_id=b["id"]))
    doc_id = ticket["document"]["id"]
    await api.req("POST", f"{base}/{doc_id}/complete", owner, 200)
    in_b = await api.req("GET", base, owner, 200, params={"folder_id": b["id"]})
    assert [d["id"] for d in in_b["items"]] == [doc_id]
    await api.req("DELETE", f"{base}/folders/{b['id']}", owner, 409)  # not empty

    r = await api.c.get(f"{base}/{doc_id}", headers=owner.headers)
    etag = r.headers["etag"]
    await api.req("PATCH", f"{base}/{doc_id}", owner, 412, json={"name": "x.txt"}, headers={"If-Match": 'W/"stale"'})
    renamed = await api.req("PATCH", f"{base}/{doc_id}", owner, 200, json={"name": "final.txt", "folder_id": None},
                            headers={"If-Match": etag})
    assert renamed["name"] == "final.txt" and renamed["folder_id"] is None
    await api.req("DELETE", f"{base}/folders/{b['id']}", owner, 204)
    folders = await api.req("GET", f"{base}/folders", owner, 200)
    assert {f["name"] for f in folders} == {"A", "C2"}


async def test_module_disabled_guard_and_outsider(api, make_user):
    owner, outsider = await make_user("o"), await make_user("x")
    ws = await api.create_workspace(owner, "No Docs", modules=[])
    r = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/documents", owner, 404)
    assert r["type"].endswith("module-disabled")
    ws2 = await api.create_workspace(owner, "Docs Personal", modules=["documents"])
    await api.req("GET", f"/api/v1/workspaces/{ws2['id']}/documents", outsider, 404)
    await api.req("GET", f"/api/v1/workspaces/{ws2['id']}/documents", owner, 200)


async def test_purge_removes_rows_and_objects(api, make_user):
    owner = await make_user("p")
    ws = await api.create_workspace(owner, "Purge Docs", modules=["documents"])
    base = f"/api/v1/workspaces/{ws['id']}/documents"
    ticket = await api.req("POST", f"{base}/uploads", owner, 201, json=_upload())
    storage = get_storage()
    key = f"documents/{ticket['upload']['path']}"
    assert key in storage.objects  # type: ignore[attr-defined]
    await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/documents", owner, 200, json={"enabled": False})
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/modules/documents/purge", owner, 204, json={"confirm": "documents"})
    assert key not in storage.objects  # type: ignore[attr-defined]
