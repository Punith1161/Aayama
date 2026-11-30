"""OneDrive project files: folder provisioning, capability checks and the "item must live inside the
project's folder" rule. Graph is an in-memory fake behind httpx.MockTransport; the connectivity port
is stubbed, so nothing external is called."""

from __future__ import annotations

import itertools
import json
from urllib.parse import unquote

import httpx
import pytest

from aayama_api.sdk import get_registry
from modules.connectivity.backend import ConnectionInfo
from modules.documents.backend import onedrive
from modules.documents.backend.onedrive import safe_name

DRIVE = "drive-1"


class FakeDrive:
    def __init__(self) -> None:
        self.ids = (f"ITEM{i:04d}" for i in itertools.count(1))
        self.items: dict[str, dict] = {"ROOT": {"id": "ROOT", "name": "root", "folder": {}, "parent": None}}
        self.tokens: list[str] = []

    def add(self, parent: str, name: str, *, folder: bool) -> dict:
        iid = next(self.ids)
        item = {"id": iid, "name": name, "parent": parent}
        item.update({"folder": {"childCount": 0}} if folder else {"file": {"mimeType": "application/pdf"}, "size": 10})
        self.items[iid] = item
        return item

    def view(self, item: dict) -> dict:
        out = {k: v for k, v in item.items() if k != "parent"}
        out["webUrl"] = f"https://onedrive.test/{item['id']}"
        out["lastModifiedDateTime"] = "2026-11-30T10:00:00Z"
        if item["parent"]:
            out["parentReference"] = {"driveId": DRIVE, "id": item["parent"]}
        if "file" in item:
            out["@microsoft.graph.downloadUrl"] = f"https://dl.onedrive.test/{item['id']}"
        return out

    def children(self, iid: str) -> list[dict]:
        return [i for i in self.items.values() if i["parent"] == iid]

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.tokens.append(request.headers.get("authorization", ""))
        path = unquote(request.url.path)
        prefix = f"/v1.0/drives/{DRIVE}/"
        if not path.startswith(prefix):
            return httpx.Response(404, json={"error": {"code": "itemNotFound"}})
        rest = path[len(prefix):]
        if rest == "root":
            return httpx.Response(200, json=self.view(self.items["ROOT"]))
        assert rest.startswith("items/")
        rest = rest[len("items/"):]
        if ":/" in rest:                                    # path addressing: items/{id}:/{name}:[/action]
            iid, tail = rest.split(":/", 1)
            name, _, action = tail.partition(":")
            if action == "/createUploadSession":
                return httpx.Response(200, json={"uploadUrl": f"https://upload.onedrive.test/{iid}/{name}",
                                                 "expirationDateTime": "2026-12-01T10:00:00Z"})
            match = [i for i in self.children(iid) if i["name"].lower() == name.lower()]
            return (httpx.Response(200, json=self.view(match[0])) if match
                    else httpx.Response(404, json={"error": {"code": "itemNotFound"}}))
        iid, _, action = rest.partition("/")
        item = self.items.get(iid)
        if item is None:
            return httpx.Response(404, json={"error": {"code": "itemNotFound"}})
        if request.method == "GET" and not action:
            return httpx.Response(200, json=self.view(item))
        if request.method == "GET" and action == "children":
            return httpx.Response(200, json={"value": [self.view(i) for i in self.children(iid)]})
        if request.method == "POST" and action == "children":
            body = json.loads(request.content)
            if any(i["name"].lower() == body["name"].lower() for i in self.children(iid)):
                return httpx.Response(409, json={"error": {"code": "nameAlreadyExists"}})
            return httpx.Response(201, json=self.view(self.add(iid, body["name"], folder=True)))
        if request.method == "POST" and action == "createUploadSession":
            return httpx.Response(200, json={"uploadUrl": f"https://upload.onedrive.test/{iid}"})
        if request.method == "POST" and action == "preview":
            return httpx.Response(200, json={"getUrl": f"https://preview.onedrive.test/{iid}"})
        if request.method == "PATCH":
            item["name"] = json.loads(request.content)["name"]
            return httpx.Response(200, json=self.view(item))
        if request.method == "DELETE":
            self.delete(iid)
            return httpx.Response(204)
        return httpx.Response(400, json={"error": {"code": "invalidRequest"}})

    def delete(self, iid: str) -> None:
        for child in self.children(iid):
            self.delete(child["id"])
        self.items.pop(iid, None)


@pytest.fixture
def drive(monkeypatch):
    fake = FakeDrive()
    onedrive.set_http_transport(httpx.MockTransport(fake.handle))
    port = get_registry().get_port("connectivity")
    connected = {"on": True}

    async def connection(conn, workspace_id, provider):
        if not connected["on"]:
            return None
        return ConnectionInfo(provider=provider, status="connected", account_email="asha@contoso.com",
                              account_name="Asha", settings={"drive_id": DRIVE})

    async def access_token(conn, workspace_id, provider, *, force_refresh=False):
        return "graph-token"

    monkeypatch.setattr(port, "connection", connection)
    monkeypatch.setattr(port, "access_token", access_token)
    fake.connected = connected  # type: ignore[attr-defined]
    yield fake
    onedrive.set_http_transport(None)


async def _setup(api, make_user):
    owner, editor, viewer, outsider = (await make_user("own"), await make_user("ed"), await make_user("vw"),
                                       await make_user("out"))
    org = await api.create_org(owner, "Drive Org")
    ws = await api.create_workspace(owner, "Drive: Office?", org_id=org["id"], modules=["projects", "documents"])
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    base = f"/api/v1/workspaces/{ws['id']}"
    a = await api.req("POST", f"{base}/projects", owner, 201, json={"name": "Alpha/Beta"})
    b = await api.req("POST", f"{base}/projects", owner, 201, json={"name": "Secret"})
    for u, role in ((editor, "contributor"), (viewer, "viewer")):
        await api.req("POST", f"{base}/projects/{a['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    return owner, editor, viewer, outsider, ws, a, b


def _od(ws, project):
    return f"/api/v1/workspaces/{ws['id']}/documents/onedrive/projects/{project['id']}"


def test_safe_name():
    assert safe_name("Drive: Office?") == "Drive- Office-"
    assert safe_name("  a/b\\c  ") == "a-b-c"
    assert safe_name("CON", "Project") == "Project"
    assert safe_name("...", "X") == "X"


async def test_not_connected(api, make_user, drive):
    owner, *_ , ws, a, _ = await _setup(api, make_user)
    drive.connected["on"] = False
    st = await api.req("GET", f"{_od(ws, a)}/status", owner, 200)
    assert st == {"connected": False, "account": None, "message": None, "folder": None}
    r = await api.req("GET", f"{_od(ws, a)}/items", owner, 409)
    assert "Connectivity" in r["detail"]


async def test_folder_provisioning_and_file_ops(api, make_user, drive):
    owner, editor, viewer, outsider, ws, a, _ = await _setup(api, make_user)
    listing = await api.req("GET", f"{_od(ws, a)}/items", viewer, 200)
    assert listing["root"]["path"] == "/Aayama/Drive- Office-/Alpha-Beta"
    assert listing["items"] == [] and len(listing["breadcrumbs"]) == 1
    root_id = listing["folder"]["id"]
    # Created once, reused afterwards
    await api.req("GET", f"{_od(ws, a)}/items", viewer, 200)
    assert sum(1 for i in drive.items.values() if i["name"] == "Alpha-Beta") == 1
    st = await api.req("GET", f"{_od(ws, a)}/status", viewer, 200)
    assert st["connected"] and st["folder"]["path"].endswith("Alpha-Beta")
    assert all(t == "Bearer graph-token" for t in drive.tokens)

    sub = await api.req("POST", f"{_od(ws, a)}/folders", editor, 201, json={"name": "Drawings"})
    await api.req("POST", f"{_od(ws, a)}/folders", editor, 409, json={"name": "drawings"})
    await api.req("POST", f"{_od(ws, a)}/folders", viewer, 403, json={"name": "Nope"})

    up = await api.req("POST", f"{_od(ws, a)}/uploads", editor, 201,
                       json={"name": "plan.pdf", "mime_type": "application/pdf", "size_bytes": 1000,
                             "parent_id": sub["id"]})
    assert up["upload_url"].startswith("https://upload.onedrive.test/") and up["chunk_size"] % (320 * 1024) == 0
    await api.req("POST", f"{_od(ws, a)}/uploads", editor, 422,
                  json={"name": "big.pdf", "mime_type": "application/pdf", "size_bytes": 26 * 1024 * 1024})
    await api.req("POST", f"{_od(ws, a)}/uploads", editor, 422,
                  json={"name": "x.exe", "mime_type": "application/x-msdownload", "size_bytes": 10})
    await api.req("POST", f"{_od(ws, a)}/uploads", viewer, 403,
                  json={"name": "a.pdf", "mime_type": "application/pdf", "size_bytes": 10})

    f = drive.add(sub["id"], "plan.pdf", folder=False)
    inner = await api.req("GET", f"{_od(ws, a)}/items", viewer, 200, params={"folder_id": sub["id"]})
    assert [c["name"] for c in inner["breadcrumbs"]] == ["Alpha-Beta", "Drawings"]
    assert inner["items"][0]["name"] == "plan.pdf" and inner["items"][0]["kind"] == "file"

    dl = await api.req("GET", f"{_od(ws, a)}/items/{f['id']}/download", viewer, 200)
    assert dl["url"] == f"https://dl.onedrive.test/{f['id']}"
    pv = await api.req("GET", f"{_od(ws, a)}/items/{f['id']}/preview", viewer, 200)
    assert pv["kind"] == "embed"
    rep = await api.req("POST", f"{_od(ws, a)}/items/{f['id']}/content", editor, 201,
                        json={"mime_type": "application/pdf", "size_bytes": 2000})
    assert rep["upload_url"].endswith(f["id"])

    await api.req("PATCH", f"{_od(ws, a)}/items/{f['id']}", viewer, 403, json={"name": "x.pdf"})
    r = await api.req("PATCH", f"{_od(ws, a)}/items/{f['id']}", editor, 200, json={"name": "final.pdf"})
    assert r["name"] == "final.pdf"
    # The project root itself can't be renamed or deleted through the API.
    await api.req("PATCH", f"{_od(ws, a)}/items/{root_id}", owner, 422, json={"name": "x"})
    await api.req("DELETE", f"{_od(ws, a)}/items/{root_id}", owner, 422)
    await api.req("DELETE", f"{_od(ws, a)}/items/{f['id']}", viewer, 403)
    await api.req("DELETE", f"{_od(ws, a)}/items/{f['id']}", owner, 204)
    assert f["id"] not in drive.items

    await api.req("GET", f"{_od(ws, a)}/items", outsider, 404)


async def test_items_outside_project_folder_are_rejected(api, make_user, drive):
    owner, editor, _, _, ws, a, b = await _setup(api, make_user)
    await api.req("GET", f"{_od(ws, a)}/items", owner, 200)
    b_list = await api.req("GET", f"{_od(ws, b)}/items", owner, 200)
    secret = drive.add(b_list["folder"]["id"], "salaries.pdf", folder=False)
    secret_dir = drive.add(b_list["folder"]["id"], "HR", folder=True)
    elsewhere = drive.add("ROOT", "personal.pdf", folder=False)
    ws_folder = next(i for i in drive.items.values() if i["name"] == "Drive- Office-")

    for item in (secret, elsewhere, ws_folder):
        base = f"{_od(ws, a)}/items/{item['id']}"
        await api.req("GET", f"{base}/download", owner, 404)
        await api.req("GET", f"{base}/preview", owner, 404)
        await api.req("PATCH", base, owner, 404, json={"name": "pwned.pdf"})
        await api.req("DELETE", base, owner, 404)
        await api.req("POST", f"{base}/content", owner, 404, json={"mime_type": "application/pdf", "size_bytes": 5})
    for folder_id in (secret_dir["id"], b_list["folder"]["id"], "ROOT"):
        await api.req("GET", f"{_od(ws, a)}/items", owner, 404, params={"folder_id": folder_id})
        await api.req("POST", f"{_od(ws, a)}/folders", owner, 404, json={"name": "x", "parent_id": folder_id})
        await api.req("POST", f"{_od(ws, a)}/uploads", owner, 404,
                      json={"name": "a.pdf", "mime_type": "application/pdf", "size_bytes": 5, "parent_id": folder_id})
    # Odd ids never reach Graph as a path
    await api.req("GET", f"{_od(ws, a)}/items/..%2F..%2Fme/download", owner, 404)
    assert secret["id"] in drive.items and secret["name"] == "salaries.pdf"
    assert elsewhere["id"] in drive.items


async def test_guest_only_sees_their_project(api, make_user, drive):
    owner, _, _, _, ws, a, b = await _setup(api, make_user)
    guest = await make_user("guest")
    code = (await api.req("POST", f"/api/v1/organisations/{ws['org_id']}/join-codes", owner, 201,
                          json={"default_role": "guest"}))["code"]
    await api.join(guest, code)
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects/{a['id']}/members", owner, 201,
                  json={"user_id": str(guest.id), "role": "viewer"})
    await api.req("GET", f"{_od(ws, a)}/items", guest, 200)
    await api.req("GET", f"{_od(ws, b)}/items", guest, 404)


async def test_deleted_project_folder_is_recreated(api, make_user, drive):
    owner, _, _, _, ws, a, _ = await _setup(api, make_user)
    first = await api.req("GET", f"{_od(ws, a)}/items", owner, 200)
    drive.delete(first["folder"]["id"])
    again = await api.req("GET", f"{_od(ws, a)}/items", owner, 200)
    assert again["folder"]["id"] != first["folder"]["id"]
    assert again["root"]["path"] == first["root"]["path"]
    relinked = await api.req("POST", f"{_od(ws, a)}/relink", owner, 200)
    assert relinked["path"] == first["root"]["path"]
