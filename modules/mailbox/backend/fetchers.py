"""Reading mail from providers. Credentials come from the connectivity port (`mail_access`) and are used
only for the duration of one call; nothing here touches the database.

* IMAP (Hostinger): blocking `imaplib` runs in a worker thread with socket timeouts and an overall
  deadline. Messages are fetched with BODY.PEEK (never marks them read) and capped in size.
* Gmail: REST API over httpx (swap the transport in tests with `set_http_transport`).

Both are incremental: IMAP by UIDVALIDITY + last UID per folder, Gmail by the last internalDate per label.
"""

from __future__ import annotations

import asyncio
import contextlib
import imaplib
import ipaddress
import re
import socket
import ssl
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx

from .mailparse import ParsedMail, imap_utf7_encode, parse_gmail, parse_imap_list, parse_rfc822

IMAP_TIMEOUT = 20                 # seconds per socket operation
OVERALL_TIMEOUT = 150             # seconds for a whole IMAP run
MAX_PER_RUN = 200                 # messages fetched per account per run
MAX_PER_FOLDER = 100
FETCH_CHUNK = 20                  # UIDs per IMAP FETCH command
MAX_RAW_BYTES = 512 * 1024        # partial fetch cap per message (attachments are not needed)
GMAIL_MAX_LIST = 500               # ids listed per window (5 pages)
GMAIL_MAX_NARROW = 24             # window halvings per label per run
GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me"
HTTP_TIMEOUT = httpx.Timeout(20.0, connect=5.0)
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

_transport: httpx.AsyncBaseTransport | None = None


def set_http_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    """Tests: route Gmail calls through a mock transport."""
    global _transport
    _transport = transport


class SyncFailed(Exception):
    """Safe to show to the user (never contains credentials)."""


@dataclass
class Cursor:
    uidvalidity: int | None = None
    last_uid: int | None = None
    last_internal_date: int | None = None


@dataclass
class FolderResult:
    folder: str
    messages: list[ParsedMail] = field(default_factory=list)
    cursor: Cursor = field(default_factory=Cursor)
    error: str | None = None
    more: bool = False             # the budget ran out before the folder was fully read


# --------------------------------------------------------------------------- IMAP
def _quote(folder: str) -> str:
    return '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _imap_date(d: datetime) -> str:
    return f"{d.day:02d}-{_MONTHS[d.month - 1]}-{d.year}"


def _connect(host: str, port: int) -> imaplib.IMAP4_SSL:
    """TLS connection to a public address only (the host was validated when it was saved; DNS may change)."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise SyncFailed(f"Couldn't find the mail server {host}") from exc
    if not any(ipaddress.ip_address(i[4][0]).is_global for i in infos):
        raise SyncFailed(f"{host} does not resolve to a public address")
    try:
        client = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=IMAP_TIMEOUT)
    except (OSError, imaplib.IMAP4.error) as exc:
        raise SyncFailed(f"Couldn't connect to {host}:{port}") from exc
    try:
        if not ipaddress.ip_address(client.sock.getpeername()[0]).is_global:
            raise SyncFailed(f"{host} does not resolve to a public address")
    except SyncFailed:
        with contextlib.suppress(Exception):
            client.logout()
        raise
    return client


def _login(access: Any) -> imaplib.IMAP4_SSL:
    if not (access.imap_host and access.username and access.password):
        raise SyncFailed("The mail account is missing its server or credentials")
    client = _connect(str(access.imap_host), int(access.imap_port or 993))
    try:
        client.login(str(access.username), str(access.password))
    except imaplib.IMAP4.error as exc:
        with contextlib.suppress(Exception):
            client.logout()
        raise SyncFailed("The mail server rejected the email address or password. "
                         "Update it in Settings → Connectivity") from exc
    return client


def _fallback_date(meta: bytes) -> datetime:
    try:
        t = imaplib.Internaldate2tuple(meta)
    except Exception:
        t = None
    return datetime.fromtimestamp(time.mktime(t), tz=UTC) if t else datetime.now(UTC)


def _fetch_folder(client: imaplib.IMAP4_SSL, folder: str, cursor: Cursor | None, since: datetime,
                  budget: int) -> FolderResult:
    res = FolderResult(folder=folder)                        # decoded name: shown, matched by rules, cursor key
    typ, _ = client.select(_quote(imap_utf7_encode(folder)), readonly=True)
    if typ != "OK":
        res.error = f"Folder “{folder}” was not found"
        return res
    _, uv_data = client.response("UIDVALIDITY")
    uidvalidity = int(uv_data[0]) if uv_data and uv_data[0] else None
    continuing = bool(cursor and cursor.uidvalidity == uidvalidity and cursor.last_uid)
    last = cursor.last_uid if continuing and cursor else 0
    if continuing:
        typ, data = client.uid("SEARCH", f"UID {int(last or 0) + 1}:*")
    else:
        typ, data = client.uid("SEARCH", "SINCE", _imap_date(since))
    if typ != "OK":
        res.error = f"Couldn't search “{folder}”"
        return res
    uids = sorted({int(x) for x in (data[0] or b"").split()} if data else set())
    uids = [u for u in uids if u > (last or 0)]           # `N:*` always returns the newest message
    take = uids[:min(budget, MAX_PER_FOLDER)]
    res.more = len(uids) > len(take)
    res.cursor = Cursor(uidvalidity=uidvalidity, last_uid=last or None)
    for i in range(0, len(take), FETCH_CHUNK):
        chunk = take[i:i + FETCH_CHUNK]
        typ, data = client.uid("FETCH", ",".join(str(u) for u in chunk),
                               f"(UID INTERNALDATE BODY.PEEK[]<0.{MAX_RAW_BYTES}>)")
        if typ != "OK":
            res.error = f"Couldn't read messages in “{folder}”"
            break
        items = list(data or [])
        for idx, item in enumerate(items):
            if not isinstance(item, tuple) or len(item) < 2:
                continue
            meta, raw = item[0], item[1]
            m = re.search(rb"UID (\d+)", meta)
            if not m and idx + 1 < len(items) and isinstance(items[idx + 1], bytes):
                m = re.search(rb"UID (\d+)", items[idx + 1])   # some servers send UID after the literal
            if not m:
                continue
            uid = int(m.group(1))
            res.messages.append(parse_rfc822(raw, folder=folder, external_id=f"imap:{folder}:{uidvalidity}:{uid}",
                                             fallback_date=_fallback_date(meta)))
        res.cursor.last_uid = max(chunk)
    return res


def _imap_sync(access: Any, folders: list[str], cursors: dict[str, Cursor], since: datetime) -> list[FolderResult]:
    client = _login(access)
    out: list[FolderResult] = []
    budget = MAX_PER_RUN
    try:
        for folder in folders:
            if budget <= 0:
                out.append(FolderResult(folder=folder, cursor=cursors.get(folder) or Cursor(), more=True))
                continue
            try:
                r = _fetch_folder(client, folder, cursors.get(folder), since, budget)
            except imaplib.IMAP4.abort as exc:
                raise SyncFailed("The mail server closed the connection") from exc
            except imaplib.IMAP4.error:
                r = FolderResult(folder=folder, error=f"Couldn't read “{folder}”")
            budget -= len(r.messages)
            out.append(r)
    except OSError as exc:
        raise SyncFailed("The connection to the mail server failed") from exc
    finally:
        with contextlib.suppress(Exception):
            client.logout()
    return out


def _imap_folders(access: Any) -> list[str]:
    client = _login(access)
    try:
        typ, data = client.list()
        if typ != "OK":
            raise SyncFailed("Couldn't list the folders")
        return parse_imap_list(list(data or []))
    except OSError as exc:
        raise SyncFailed("The connection to the mail server failed") from exc
    finally:
        with contextlib.suppress(Exception):
            client.logout()


async def imap_sync(access: Any, folders: list[str], cursors: dict[str, Cursor], since: datetime) -> list[FolderResult]:
    try:
        return await asyncio.wait_for(asyncio.to_thread(_imap_sync, access, folders, cursors, since),
                                      timeout=OVERALL_TIMEOUT)
    except TimeoutError as exc:
        raise SyncFailed("The mail server took too long to answer") from exc


async def imap_folders(access: Any) -> list[str]:
    try:
        return await asyncio.wait_for(asyncio.to_thread(_imap_folders, access), timeout=60)
    except TimeoutError as exc:
        raise SyncFailed("The mail server took too long to answer") from exc


# --------------------------------------------------------------------------- Gmail
def _client(token: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=HTTP_TIMEOUT, transport=_transport,
                             headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})


async def _get(client: httpx.AsyncClient, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    try:
        r = await client.get(f"{GMAIL_API}{path}", params=params)
    except httpx.HTTPError as exc:
        raise SyncFailed("Couldn't reach Gmail") from exc
    if r.status_code in (401, 403):
        raise SyncFailed("Gmail refused access. A manager may need to connect Gmail again")
    if r.status_code == 429:
        raise SyncFailed("Gmail is rate limiting requests. Try again in a few minutes")
    if r.status_code >= 400:
        raise SyncFailed(f"Gmail returned an error ({r.status_code})")
    body = r.json()
    return body if isinstance(body, dict) else {}


async def gmail_labels(access: Any) -> list[dict[str, str]]:
    async with _client(str(access.access_token)) as c:
        body = await _get(c, "/labels")
    labels = [{"id": str(x.get("id")), "name": str(x.get("name")), "type": str(x.get("type") or "user")}
              for x in body.get("labels") or [] if x.get("id") and x.get("name")]
    return sorted(labels, key=lambda x: (x["type"] != "system", x["name"].lower()))


async def _gmail_list(c: httpx.AsyncClient, label_id: str, query: str) -> tuple[list[str], bool]:
    """Message ids for the query, newest first, at most GMAIL_MAX_LIST. True when the listing was cut short."""
    ids: list[str] = []
    page: str | None = None
    while True:
        params: dict[str, Any] = {"labelIds": label_id, "q": query, "maxResults": 100}
        if page:
            params["pageToken"] = page
        listing = await _get(c, "/messages", params)
        ids.extend(str(m["id"]) for m in listing.get("messages") or [] if m.get("id"))
        page = listing.get("nextPageToken")
        if not page:
            return ids, False
        if len(ids) >= GMAIL_MAX_LIST:
            return ids, True


async def _gmail_window(c: httpx.AsyncClient, label_id: str, after_s: int) -> tuple[list[str], int | None]:
    """The complete id listing of the oldest window starting at `after_s` (epoch seconds) that fits in
    GMAIL_MAX_LIST, newest first, and the window's end (epoch seconds, exclusive) when it had to be
    narrowed — more mail lies after it — else None.

    Gmail only lists newest first, so a truncated listing holds the newest messages, not the oldest; reading
    those and advancing the cursor past them would skip everything older for good. Instead the window's end
    (`before:`) is halved until the listing is complete, so the cursor only moves past mail that was listed."""
    before_s: int | None = None
    for _ in range(GMAIL_MAX_NARROW):
        query = f"after:{after_s}" + (f" before:{before_s}" if before_s else "")
        ids, truncated = await _gmail_list(c, label_id, query)
        if not truncated:
            return ids, before_s
        end = before_s or int(time.time()) + 1
        if end - after_s <= 1:
            break
        before_s = after_s + (end - after_s) // 2
    # More than GMAIL_MAX_LIST messages within about a second: read what was listed; the cursor stays in
    # that second (`after:` is inclusive at second precision), so it is listed again next run and deduped.
    return ids, None


async def gmail_sync(access: Any, folders: list[str], cursors: dict[str, Cursor], since: datetime) -> list[FolderResult]:
    """`folders` are label names ("INBOX", "Clients/Acme"); unknown names are reported, not fatal."""
    out: list[FolderResult] = []
    budget = MAX_PER_RUN
    since_ms = int(since.timestamp() * 1000)
    async with _client(str(access.access_token)) as c:
        body = await _get(c, "/labels")
        by_name = {str(x.get("name")).lower(): str(x.get("id")) for x in body.get("labels") or []}
        for folder in folders:
            cur = cursors.get(folder) or Cursor()
            res = FolderResult(folder=folder, cursor=Cursor(last_internal_date=cur.last_internal_date))
            out.append(res)
            label_id = by_name.get(folder.lower())
            if not label_id:
                res.error = f"Label “{folder}” was not found"
                continue
            if budget <= 0:
                res.more = True
                continue
            after_ms = max(cur.last_internal_date or 0, since_ms)
            ids, window_end = await _gmail_window(c, label_id, after_ms // 1000)
            ids.reverse()                                       # Gmail lists newest first; read oldest first
            take = ids[:min(budget, MAX_PER_FOLDER)]
            res.more = len(ids) > len(take) or window_end is not None
            newest = cur.last_internal_date or 0
            for gid in take:
                msg = await _get(c, f"/messages/{gid}", {"format": "full"})
                pm = parse_gmail(msg, folder=folder)
                res.messages.append(pm)
                newest = max(newest, int(pm.extra.get("internal_date") or 0))
            budget -= len(take)
            if window_end is not None and len(take) == len(ids):
                # The whole narrowed window was read: move to its end even if its tail (or all of it) was
                # empty, keeping its last second so the next listing overlaps rather than gaps.
                newest = max(newest, (window_end - 1) * 1000)
            res.cursor.last_internal_date = newest or None
    return out
