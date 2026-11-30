"""Microsoft Graph (OneDrive) client and pure helpers for project folders.

Tokens come from the connectivity module's port; this file never sees refresh tokens. All HTTP goes
through `http_client()` so tests can install an `httpx.MockTransport`.
"""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import quote

import httpx

from aayama_api.sdk import Conflict, DomainError, NotFound, ValidationFailed

GRAPH = "https://graph.microsoft.com/v1.0"
TIMEOUT = httpx.Timeout(20.0, connect=5.0)
MAX_DEPTH = 32                 # deepest subfolder chain we walk when checking ancestry
MAX_LIST = 1000                # items listed per folder (follows @odata.nextLink up to this)
ROOT_FOLDER = "Aayama"
ITEM_ID = re.compile(r"^[A-Za-z0-9!._-]{1,200}$")

_transport: httpx.AsyncBaseTransport | None = None


def set_http_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    """Tests: route Graph calls through a mock transport."""
    global _transport
    _transport = transport


def http_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=TIMEOUT, transport=_transport)


class OneDriveUnavailable(DomainError):
    status, code, title = 503, "onedrive-unavailable", "OneDrive is unavailable. Try again shortly"


class OneDriveError(DomainError):
    status, code, title = 502, "onedrive-error", "OneDrive returned an error"


class InsufficientStorage(DomainError):
    status, code, title = 507, "onedrive-storage-full", "The OneDrive is full"


# --------------------------------------------------------------------------- names
_BAD_CHARS = re.compile(r'["*:<>?/\\|#%\x00-\x1f]')
_RESERVED = {"con", "prn", "aux", "nul", "lock", "desktop.ini", ".lock", "_vti_"} | {f"com{i}" for i in range(10)} | {
    f"lpt{i}" for i in range(10)}


def safe_name(name: str, fallback: str = "Untitled", max_len: int = 120) -> str:
    """A name OneDrive accepts as a single path segment (no separators, no reserved names)."""
    cleaned = _BAD_CHARS.sub("-", name)
    cleaned = re.sub(r"\s+", " ", cleaned).strip().strip(".").strip()
    cleaned = cleaned[:max_len].rstrip(". ")
    if not cleaned or cleaned.lower() in _RESERVED or cleaned.lower().startswith("~$") or "_vti_" in cleaned.lower():
        return fallback
    return cleaned


def check_item_id(item_id: str) -> str:
    if not ITEM_ID.match(item_id):
        raise NotFound("File not found")
    return item_id


# --------------------------------------------------------------------------- client
TokenGetter = Callable[[bool], Awaitable[str]]


class Graph:
    """Thin Graph client bound to one drive. Retries once with a forced token refresh on 401."""

    def __init__(self, token: TokenGetter, drive_id: str) -> None:
        self._token = token
        self.drive_id = drive_id

    def items(self, item_id: str) -> str:
        return f"{GRAPH}/drives/{quote(self.drive_id, safe='!')}/items/{quote(item_id, safe='!')}"

    async def call(self, method: str, url: str, *, json: Any = None, params: dict[str, str] | None = None,
                   not_found: str = "File not found") -> dict[str, Any]:
        for attempt in (0, 1):
            token = await self._token(attempt == 1)
            try:
                async with http_client() as c:
                    r = await c.request(method, url, json=json, params=params,
                                        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
            except httpx.HTTPError as exc:
                raise OneDriveUnavailable() from exc
            if r.status_code == 401 and attempt == 0:
                continue
            return _handle(r, not_found)
        raise OneDriveError("OneDrive refused the stored sign-in. A manager may need to reconnect it")

    async def get_item(self, item_id: str, *, select: str | None = None) -> dict[str, Any]:
        params = {"$select": select} if select else None
        return await self.call("GET", self.items(item_id), params=params)

    async def children(self, item_id: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        url: str | None = self.items(item_id) + "/children"
        params: dict[str, str] | None = {"$top": "200"}
        while url and len(out) < MAX_LIST:
            page = await self.call("GET", url, params=params, not_found="Folder not found")
            out.extend(page.get("value", []))
            url, params = page.get("@odata.nextLink"), None
            if url and not url.startswith(GRAPH + "/"):
                break                        # never follow a link off Graph
        return out[:MAX_LIST]

    async def child_by_name(self, parent_id: str, name: str) -> dict[str, Any] | None:
        try:
            return await self.call("GET", f"{self.items(parent_id)}:/{quote(name)}:")
        except NotFound:
            return None

    async def create_folder(self, parent_id: str, name: str, conflict: str = "fail") -> dict[str, Any]:
        return await self.call("POST", self.items(parent_id) + "/children",
                               json={"name": name, "folder": {}, "@microsoft.graph.conflictBehavior": conflict})


def _handle(r: httpx.Response, not_found: str) -> dict[str, Any]:
    if (r.status_code == 204 or not r.content) and r.status_code < 400:
        return {}
    try:
        data: dict[str, Any] = r.json()
    except ValueError:
        data = {}
    if r.status_code < 400:
        return data
    code = str((data.get("error") or {}).get("code") or r.status_code)
    if r.status_code == 404:
        raise NotFound(not_found)
    if r.status_code == 409 or code == "nameAlreadyExists":
        raise Conflict("An item with that name already exists here")
    if r.status_code == 400:
        raise ValidationFailed(f"OneDrive rejected the request ({code})")
    if r.status_code == 403:
        raise OneDriveError(f"OneDrive denied access ({code})")
    if r.status_code == 507:
        raise InsufficientStorage()
    if r.status_code in (429, 503, 504):
        raise OneDriveUnavailable()
    raise OneDriveError(f"OneDrive returned an error ({code})")


# --------------------------------------------------------------------------- folders + ancestry
async def ensure_path(g: Graph, segments: list[str]) -> dict[str, Any]:
    """Walk/create /seg1/seg2/... from the drive root and return the last folder item."""
    parent = await g.call("GET", f"{GRAPH}/drives/{quote(g.drive_id, safe='!')}/root")
    for seg in segments:
        found = await g.child_by_name(parent["id"], seg)
        if found is not None and "folder" not in found:
            # a file already has that name: create a folder next to it with a numbered name
            parent = await g.create_folder(parent["id"], seg, conflict="rename")
            continue
        if found is None:
            try:
                found = await g.create_folder(parent["id"], seg)
            except Conflict:                 # created concurrently
                found = await g.child_by_name(parent["id"], seg)
                if found is None:
                    raise
        parent = found
    return parent


class OutsideFolder(NotFound):
    """The item is not inside the project's folder: reported as not found so nothing leaks."""


async def ensure_inside(g: Graph, root_id: str, item_id: str) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """Fetch `item_id` and prove it lives under `root_id` by walking parent ids up the drive.

    Returns the item and the folders between the root and the item (root excluded, item excluded).
    Raises OutsideFolder (404) for anything outside, including items on another drive."""
    check_item_id(item_id)
    item = await g.get_item(item_id)
    if item.get("id") == root_id:
        return item, []
    chain: list[dict[str, str]] = []
    cur = item
    for _ in range(MAX_DEPTH):
        ref = cur.get("parentReference") or {}
        drive = ref.get("driveId")
        if drive and str(drive).lower() != g.drive_id.lower():
            break
        parent_id = ref.get("id")
        if not parent_id:
            break                            # reached the drive root without meeting the project folder
        if parent_id == root_id:
            chain.reverse()
            return item, chain
        cur = await g.get_item(parent_id, select="id,name,parentReference")
        chain.append({"id": cur["id"], "name": cur.get("name", "")})
    raise OutsideFolder("File not found")
