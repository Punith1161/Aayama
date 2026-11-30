# ruff: noqa: S105, S106  (fake test credentials)
"""Mailbox account sync + client → project routing rules.

IMAP is a fake `imaplib.IMAP4_SSL`, Gmail an `httpx.MockTransport`; the connectivity port is monkeypatched
(as in the documents/OneDrive tests). No real network."""

from __future__ import annotations

import base64
import uuid
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from email.utils import format_datetime

import httpx
import pytest
from sqlalchemy import text

from aayama_api.sdk import get_registry
from modules.connectivity.backend import ConnectionInfo, ConnectionUnavailable, MailAccess
from modules.mailbox.backend import fetchers
from modules.mailbox.backend.domain import categorise, matching_project_rule
from modules.mailbox.backend.mailparse import (
    html_to_text,
    imap_utf7_decode,
    imap_utf7_encode,
    parse_imap_list,
    parse_rfc822,
)
from modules.mailbox.backend.sync import sync_job

P1, P2 = uuid.uuid4(), uuid.uuid4()


# --------------------------------------------------------------------------- pure
def test_project_and_folder_rules():
    rules = [
        {"id": 1, "field": "folder", "match_type": "equals", "contains": "Clients/Acme", "category": None,
         "project_id": P1},
        {"id": 2, "field": "from", "match_type": "contains", "contains": "@acmeclient.com", "category": "important",
         "project_id": P2},
        {"id": 3, "field": "subject", "contains": "invoice", "category": "follow_up", "project_id": None},
    ]
    in_folder = {"from_address": "Bo <bo@acmeclient.com>", "subject": "Invoice", "source_folder": "clients/acme"}
    assert matching_project_rule(rules, in_folder)["project_id"] == P1          # first project rule wins
    assert categorise(rules, in_folder) == "important"                           # project-only rule skipped
    sub = {"from_address": "x@y.com", "subject": "hi", "source_folder": "Clients/Acme/Old"}
    assert matching_project_rule(rules, sub) is None                             # equals, not contains
    assert matching_project_rule(rules, {"from_address": "BO@ACMECLIENT.COM"})["project_id"] == P2
    assert matching_project_rule(rules, {"from_address": "x@y.com", "subject": "invoice"}) is None
    assert categorise(rules, {"from_address": "x@y.com", "subject": "invoice"}) == "follow_up"


def test_html_and_rfc822_parsing():
    html = ("<html><head><style>p{color:red}</style><script>alert('x')</script></head>"
            "<body><p>Hello&nbsp;<b>Asha</b> &amp; team</p><div>Line two</div><img src=x onerror=alert(1)></body></html>")
    text = html_to_text(html)
    assert text == "Hello Asha & team\n\nLine two" or text == "Hello Asha & team\nLine two"
    assert "<" not in text and "alert" not in text and "color" not in text

    raw = _rfc822("<m1@acme>", "Client <client@acme.com>", "Quote", html=html)
    pm = parse_rfc822(raw, folder="INBOX", external_id="imap:INBOX:7:1", fallback_date=datetime.now(UTC))
    assert pm.message_id == "<m1@acme>" and pm.from_address == "Client <client@acme.com>"
    assert pm.to_addresses == ["Me <me@example.com>"] and pm.subject == "Quote" and "Asha" in pm.body_text
    assert "<b>" not in pm.body_text
    assert parse_imap_list([b'(\\HasNoChildren) "/" "INBOX"', b'(\\Noselect \\HasChildren) "/" "Clients"',
                            b'(\\HasNoChildren) "/" "Clients/Acme Corp"', b"(\\HasNoChildren) \".\" Sent"]) == \
        ["INBOX", "Clients/Acme Corp", "Sent"]


def test_imap_folder_names_are_modified_utf7():
    pairs = {"Clientes/Se&APE-or": "Clientes/Señor", "&-": "&", "R&-D": "R&D", "INBOX": "INBOX",
             "&ZeVnLIqe-": "日本語", "Caf&AOk- &- Bar": "Café & Bar"}
    for wire, plain in pairs.items():
        assert imap_utf7_decode(wire) == plain and imap_utf7_encode(plain) == wire
    assert imap_utf7_decode("Broken&@@-") == "Broken&@@-"                    # malformed: left as is
    assert parse_imap_list([b'(\\HasNoChildren) "/" "Clientes/Se&APE-or"', b'(\\HasNoChildren) "/" "A&-B"']) == \
        ["Clientes/Señor", "A&B"]


async def test_imap_sync_selects_encoded_folder_and_matches_decoded_name(api, make_user, mail_port, imap_server):
    owner, _, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    imap_server.folders["Clientes/Se&APE-or"] = {"uv": 5, "msgs": {}}
    imap_server.add("Clientes/Se&APE-or", 1, _rfc822("<s1@x>", "cliente@ejemplo.es", "Hola"))
    project = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Señor"})
    await api.req("POST", f"{base}/rules", owner, 201, json={"field": "folder", "match_type": "equals",
                                                              "contains": "Clientes/Señor", "project_id": project["id"]})
    names = [f["name"] for f in await api.req("GET", f"{base}/sync/hostinger_mail/folders", owner, 200)]
    assert "Clientes/Señor" in names
    await api.req("PUT", f"{base}/sync/hostinger_mail", owner, 200, json={"folders": ["Clientes/Señor"]})
    out = await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 200)
    assert out["ok"] and out["inserted"] == 1 and out["routed"] == 1, out
    [m] = [m for m in (await api.req("GET", f"{base}/messages", owner, 200))["items"] if m["subject"] == "Hola"]
    assert m["project_id"] == project["id"]


# --------------------------------------------------------------------------- fakes
def _rfc822(mid: str, sender: str, subject: str, *, text: str | None = None, html: str | None = None,
            when: datetime | None = None) -> bytes:
    m = EmailMessage()
    m["Message-ID"] = mid
    m["From"] = sender
    m["To"] = "Me <me@example.com>"
    m["Subject"] = subject
    m["Date"] = format_datetime(when or datetime.now(UTC) - timedelta(hours=1))
    if html is not None:
        m.set_content(html, subtype="html")
    else:
        m.set_content(text or "Hello")
    return bytes(m)


class FakeImapServer:
    def __init__(self):
        self.folders: dict[str, dict] = {"INBOX": {"uv": 7, "msgs": {}}, "Clients/Acme": {"uv": 3, "msgs": {}}}
        self.logins: list[tuple[str, str]] = []
        self.fetch_specs: list[str] = []

    def add(self, folder: str, uid: int, raw: bytes) -> None:
        self.folders[folder]["msgs"][uid] = raw

    def factory(self):
        server = self

        class Sock:
            def getpeername(self):
                return ("93.184.216.34", 993)

        class FakeIMAP:
            def __init__(self, host, port, ssl_context=None, timeout=None):
                assert timeout and port == 993
                self.sock = Sock()
                self.selected: str | None = None

            def login(self, user, password):
                server.logins.append((user, password))
                if password != "imap-pass":
                    raise fetchers.imaplib.IMAP4.error("AUTHENTICATIONFAILED")

            def select(self, name, readonly=False):
                assert readonly
                name = name.strip('"')
                if name not in server.folders:
                    return ("NO", [b"no such folder"])
                self.selected = name
                return ("OK", [str(len(server.folders[name]["msgs"])).encode()])

            def response(self, code):
                assert code == "UIDVALIDITY"
                return (code, [str(server.folders[self.selected]["uv"]).encode()])

            def uid(self, command, *args):
                msgs = server.folders[self.selected]["msgs"]
                if command == "SEARCH":
                    crit = " ".join(a for a in args if a)
                    if crit.startswith("UID "):
                        lo = int(crit.split()[1].split(":")[0])
                        found = [u for u in msgs if u >= lo] or ([max(msgs)] if msgs else [])
                    else:
                        assert crit.startswith("SINCE ")
                        found = list(msgs)
                    return ("OK", [" ".join(str(u) for u in sorted(found)).encode()])
                assert command == "FETCH" and "BODY.PEEK[]" in args[1]
                server.fetch_specs.append(args[1])
                out: list = []
                for u in (int(x) for x in args[0].split(",")):
                    raw = msgs[u]
                    out.append((f'{u} (UID {u} INTERNALDATE "01-Dec-2026 10:00:00 +0000" BODY[]<0> {{{len(raw)}}}'
                                .encode(), raw))
                    out.append(b")")
                return ("OK", out)

            def list(self):
                return ("OK", [f'(\\HasNoChildren) "/" "{n}"'.encode() for n in server.folders])

            def logout(self):
                return ("BYE", [])

        return FakeIMAP


@pytest.fixture
def mail_port(monkeypatch):
    """Connectivity port with Hostinger + Gmail connected (credentials only reachable server-side)."""
    port = get_registry().get_port("connectivity")
    state = {"connected": {"hostinger_mail", "gmail"}}

    async def connection(conn, workspace_id, provider):
        if provider not in state["connected"]:
            return None
        return ConnectionInfo(provider=provider, status="connected", account_email=f"me@{provider}.test",
                              account_name="Me")

    async def mail_access(conn, workspace_id, provider):
        if provider not in state["connected"]:
            raise ConnectionUnavailable("not connected")
        if provider == "gmail":
            return MailAccess(provider=provider, account_email="me@gmail.com", access_token="g-token")
        return MailAccess(provider=provider, account_email="me@example.com", imap_host="imap.hostinger.com",
                          imap_port=993, username="me@example.com", password="imap-pass")

    monkeypatch.setattr(port, "connection", connection)
    monkeypatch.setattr(port, "mail_access", mail_access)
    return state


@pytest.fixture
def imap_server(monkeypatch):
    server = FakeImapServer()
    monkeypatch.setattr(fetchers.imaplib, "IMAP4_SSL", server.factory())
    monkeypatch.setattr(fetchers.socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("93.184.216.34", 993))])
    return server


async def _office(api, make_user):
    owner, alice, bob = await make_user("own"), await make_user("alice"), await make_user("bob")
    org = await api.create_org(owner, "Sync Org")
    ws = await api.create_workspace(owner, "Sync Office", org_id=org["id"], modules=["projects", "mailbox"])
    for u in (alice, bob):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": "editor"})
    return owner, alice, bob, ws


# --------------------------------------------------------------------------- rules → projects (manual mail)
async def test_project_rules_permissions_and_apply(api, make_user, dispatcher):
    owner, alice, bob, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    project = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201,
                            json={"name": "Acme Website"})
    early = await api.req("POST", f"{base}/messages", alice, 201,
                          json={"from_address": "pm@acmeclient.com", "subject": "Kick-off"})
    assert early["project_id"] is None

    rule = {"field": "from", "contains": "@acmeclient.com", "project_id": project["id"]}
    await api.req("POST", f"{base}/rules", alice, 404, json=rule)              # not in the project
    pbase = f"/api/v1/workspaces/{ws['id']}/projects/{project['id']}/members"
    await api.req("POST", pbase, owner, 201, json={"user_id": str(bob.id), "role": "viewer"})
    await api.req("POST", f"{base}/rules", bob, 403, json=rule)                # project viewer can't route into it
    await api.req("POST", pbase, owner, 201, json={"user_id": str(alice.id), "role": "contributor"})
    await api.req("POST", f"{base}/rules", alice, 422, json={"field": "from", "contains": "x"})   # no action
    await api.req("POST", f"{base}/rules", alice, 422, json={**rule, "field": "nope"})
    await api.req("POST", f"{base}/rules", alice, 404, json={**rule, "project_id": str(uuid.uuid4())})
    r = await api.req("POST", f"{base}/rules", alice, 201, json=rule)
    assert r["project_id"] == project["id"] and r["project_name"] == "Acme Website" and r["category"] is None
    folder_rule = await api.req("POST", f"{base}/rules", alice, 201,
                                json={"field": "folder", "match_type": "equals", "contains": "Clients/Acme",
                                      "category": "important", "position": 1})
    assert folder_rule["field"] == "folder" and folder_rule["match_type"] == "equals"

    m = await api.req("POST", f"{base}/messages", alice, 201,
                      json={"from_address": "Pat <pat@acmeclient.com>", "subject": "Homepage feedback"})
    assert m["project_id"] == project["id"] and m["category"] == "inbox"
    private = await api.req("POST", f"{base}/messages", alice, 201,
                            json={"from_address": "pat@acmeclient.com", "subject": "Personal", "project_id": None})
    assert private["project_id"] is None                                       # explicit "private" wins

    # bob (project viewer) reads routed mail, not alice's private mail
    seen = await api.req("GET", f"{base}/messages", bob, 200, params={"project_id": project["id"]})
    assert [x["id"] for x in seen["items"]] == [m["id"]]

    applied = await api.req("POST", f"{base}/rules/apply", alice, 200)
    assert applied["linked"] == 2 and applied["scanned"] >= 3                 # early + the "private" one
    assert (await api.req("GET", f"{base}/messages/{early['id']}", bob, 200))["project_name"] == "Acme Website"
    await api.req("POST", f"{base}/rules/apply", bob, 200)                    # own (empty) rules: no-op

    # update: clearing the project needs another action; moving to a project you can't contribute to fails
    other = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Secret"})
    await api.req("PATCH", f"{base}/rules/{r['id']}", alice, 422, json={"project_id": None})
    await api.req("PATCH", f"{base}/rules/{r['id']}", alice, 404, json={"project_id": other["id"]})
    upd = await api.req("PATCH", f"{base}/rules/{r['id']}", alice, 200, json={"category": "later", "project_id": None})
    assert upd["project_id"] is None and upd["category"] == "later"
    assert await api.req("GET", f"{base}/client-emails", alice, 200) == []    # clients module off
    await dispatcher.drain()


async def _logged(engine, mail_id) -> list[dict]:
    async with engine.begin() as conn:
        rows = (await conn.execute(text(
            "select payload from core.outbox where type = 'mail.logged' and payload->>'mail_id' = :m "
            "order by occurred_at, id"), {"m": str(mail_id)})).all()
    return [r[0] for r in rows]


async def test_apply_rules_puts_newly_linked_mail_on_the_timeline(api, make_user, engine):
    owner, _, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    project = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Acme"})
    early = await api.req("POST", f"{base}/messages", owner, 201,
                          json={"from_address": "pm@acmeclient.com", "subject": "Kick-off"})
    assert [p["project_id"] for p in await _logged(engine, early["id"])] == [None]    # private when logged
    r = await api.req("POST", f"{base}/rules", owner, 201,
                      json={"field": "from", "contains": "@acmeclient.com", "project_id": project["id"]})
    assert (await api.req("POST", f"{base}/rules/apply", owner, 200))["linked"] == 1
    logged = await _logged(engine, early["id"])
    assert len(logged) == 2 and logged[-1]["project_id"] == project["id"]
    assert logged[-1]["routed_by_rule"] == r["id"] and logged[-1]["title"] == "Kick-off"


async def test_deleting_project_keeps_category_rules(api, make_user):
    owner, _, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    project = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Gone"})
    both = await api.req("POST", f"{base}/rules", owner, 201, json={
        "field": "from", "contains": "@acme.com", "category": "important", "project_id": project["id"]})
    only = await api.req("POST", f"{base}/rules", owner, 201, json={
        "field": "subject", "contains": "acme", "project_id": project["id"]})
    plain = await api.req("POST", f"{base}/rules", owner, 201, json={
        "field": "subject", "contains": "invoice", "category": "follow_up"})
    await api.req("DELETE", f"/api/v1/workspaces/{ws['id']}/projects/{project['id']}", owner, 204)
    rules = {r["id"]: r for r in await api.req("GET", f"{base}/rules", owner, 200)}
    assert set(rules) == {both["id"], plain["id"]} and only["id"] not in rules     # project-only rule removed
    assert rules[both["id"]]["category"] == "important" and rules[both["id"]]["project_id"] is None
    m = await api.req("POST", f"{base}/messages", owner, 201, json={"from_address": "x@acme.com", "subject": "Hi"})
    assert m["category"] == "important" and m["project_id"] is None


# --------------------------------------------------------------------------- IMAP sync
async def test_imap_sync_routes_dedupes_and_is_incremental(api, make_user, mail_port, imap_server, engine):
    owner, alice, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    acme = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Acme Website"})
    big = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Big Client"})
    await api.req("POST", f"{base}/rules", owner, 201, json={"field": "folder", "match_type": "equals",
                                                              "contains": "Clients/Acme", "project_id": acme["id"]})
    await api.req("POST", f"{base}/rules", owner, 201, json={"field": "from", "contains": "@bigclient.com",
                                                              "category": "important", "project_id": big["id"]})

    accounts = await api.req("GET", f"{base}/sync", alice, 200)
    hm = next(a for a in accounts if a["provider"] == "hostinger_mail")
    assert hm["connected"] and hm["sync"] is None and hm["can_manage"] is False
    await api.req("PUT", f"{base}/sync/hostinger_mail", alice, 403, json={"folders": []})   # managers only
    await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 409)                    # not enabled yet
    await api.req("PUT", f"{base}/sync/nope", owner, 404, json={})

    folders = await api.req("GET", f"{base}/sync/hostinger_mail/folders", owner, 200)
    assert [f["name"] for f in folders] == ["INBOX", "Clients/Acme"]
    cfg = await api.req("PUT", f"{base}/sync/hostinger_mail", owner, 200,
                        json={"folders": ["Clients/Acme", "inbox", "Clients/Acme"], "lookback_days": 14})
    assert cfg["sync"]["folders"] == ["Clients/Acme"] and cfg["sync"]["is_mine"]
    await api.req("PUT", f"{base}/sync/hostinger_mail", alice, 403, json={})

    html = "<p>Please see the <b>brief</b></p><script>steal()</script>"
    imap_server.add("INBOX", 1, _rfc822("<b1@big>", "Dana <dana@bigclient.com>", "Brief", html=html))
    imap_server.add("INBOX", 2, _rfc822("<n1@news>", "news@letters.com", "Weekly news"))
    imap_server.add("INBOX", 3, _rfc822("<a1@acme>", "pat@acme.example", "Design review"))
    imap_server.add("Clients/Acme", 10, _rfc822("<a1@acme>", "pat@acme.example", "Design review"))   # same mail
    imap_server.add("Clients/Acme", 11, _rfc822("<a2@acme>", "lee@acme.example", "Logo"))

    out = await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 200)
    assert out["ok"] and out["fetched"] == 5 and out["inserted"] == 4 and out["routed"] == 3, out
    review = next(m for m in (await api.req("GET", f"{base}/messages", owner, 200))["items"]
                  if m["subject"] == "Design review")
    logged = await _logged(engine, review["id"])            # stored from INBOX, routed by the folder dedupe
    assert [(p["project_id"], p["source"]) for p in logged] == [(acme["id"], "hostinger_mail")]
    assert logged[0]["routed_by_rule"]
    assert out["account"]["sync"]["last_status"] == "ok" and out["account"]["sync"]["last_count"] == 4
    assert set(imap_server.logins) == {("me@example.com", "imap-pass")}       # folder list + sync
    assert all("PEEK" in s for s in imap_server.fetch_specs)                    # never marks mail as read

    items = (await api.req("GET", f"{base}/messages", owner, 200, params={"limit": 50}))["items"]
    by_subject = {m["subject"]: m for m in items}
    assert set(by_subject) == {"Brief", "Weekly news", "Design review", "Logo"}
    brief = by_subject["Brief"]
    assert brief["project_name"] == "Big Client" and brief["category"] == "important"
    assert brief["source"] == "hostinger_mail" and brief["source_folder"] == "INBOX"
    assert "brief" in brief["body_text"] and "<" not in brief["body_text"] and "steal" not in brief["body_text"]
    assert by_subject["Design review"]["project_name"] == "Acme Website"       # deduped, routed by its folder
    assert by_subject["Logo"]["project_name"] == "Acme Website"
    assert by_subject["Weekly news"]["project_id"] is None
    # private synced mail stays private; routed mail follows project visibility
    assert (await api.req("GET", f"{base}/messages", alice, 200))["items"] == []
    await api.req("GET", f"{base}/messages/{by_subject['Weekly news']['id']}", alice, 404)

    # incremental: nothing new → nothing fetched
    out = await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 200)
    assert out["fetched"] == 0 and out["inserted"] == 0
    imap_server.add("INBOX", 4, _rfc822("<b2@big>", "dana@bigclient.com", "Follow-up"))
    out = await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 200)
    assert out["fetched"] == 1 and out["inserted"] == 1 and out["routed"] == 1

    # UIDVALIDITY changed: the folder is re-read from the look-back window and deduped by Message-ID
    imap_server.folders["INBOX"]["uv"] = 8
    out = await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 200)
    assert out["fetched"] == 4 and out["inserted"] == 0

    # the scheduled job picks up new mail too
    imap_server.add("Clients/Acme", 12, _rfc822("<a3@acme>", "lee@acme.example", "Invoice"))
    async with engine.begin() as conn:     # only this workspace's account (other tests may leave configs)
        await conn.exec_driver_sql(f"update mailbox.sync_configs set enabled = false where workspace_id <> '{ws['id']}'")
    async with engine.begin() as conn:
        assert await sync_job(conn) == 1

    # a folder that disappeared is reported on the account, the rest still syncs
    imap_server.folders.pop("Clients/Acme")
    out = await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 200)
    assert out["ok"] is False and "Clients/Acme" in out["message"]
    assert out["account"]["sync"]["last_status"] == "error"

    # a manager can turn it off; messages stay
    await api.req("DELETE", f"{base}/sync/hostinger_mail", owner, 204)
    assert len((await api.req("GET", f"{base}/messages", owner, 200, params={"limit": 50}))["items"]) == 6


async def test_sync_connection_unavailable(api, make_user, mail_port, imap_server):
    owner, _, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    await api.req("PUT", f"{base}/sync/hostinger_mail", owner, 200, json={})
    mail_port["connected"].discard("hostinger_mail")
    out = await api.req("POST", f"{base}/sync/hostinger_mail/run", owner, 200)
    assert out["ok"] is False and out["account"]["sync"]["last_error"]
    await api.req("PUT", f"{base}/sync/hostinger_mail", owner, 409, json={})   # not connected any more


# --------------------------------------------------------------------------- Gmail sync
def _b64(s: str) -> str:
    return base64.urlsafe_b64encode(s.encode()).decode().rstrip("=")


class FakeGmail:
    def __init__(self):
        now = int(datetime.now(UTC).timestamp() * 1000)
        self.labels = [{"id": "INBOX", "name": "INBOX", "type": "system"},
                       {"id": "SPAM", "name": "SPAM", "type": "system"},
                       {"id": "Label_7", "name": "Clients/Acme", "type": "user"}]
        self.messages: dict[str, dict] = {}
        self.queries: list[str] = []
        self.add("g1", ["INBOX"], "<g1@acme>", "pat@acmeclient.com", "Kick-off", now - 3_600_000,
                 html="<div>Agenda <i>attached</i></div>")
        self.add("g2", ["INBOX", "Label_7"], "<g2@acme>", "lee@other.com", "Mockups", now - 1_800_000)
        self.add("g3", ["INBOX"], None, "news@letters.com", "News", now - 600_000)

    def add(self, gid, labels, mid, sender, subject, internal, html=None):
        headers = [{"name": "From", "value": sender}, {"name": "To", "value": "me@gmail.com"},
                   {"name": "Subject", "value": subject}]
        if mid:
            headers.append({"name": "Message-ID", "value": mid})
        payload = ({"mimeType": "multipart/alternative", "headers": headers, "parts": [
                        {"mimeType": "text/html", "body": {"data": _b64(html)}}]} if html else
                   {"mimeType": "text/plain", "headers": headers, "body": {"data": _b64(f"Body of {subject}")}})
        self.messages[gid] = {"id": gid, "labelIds": labels, "internalDate": str(internal), "payload": payload}

    def handle(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer g-token"
        path = request.url.path.removeprefix("/gmail/v1/users/me")
        if path == "/labels":
            return httpx.Response(200, json={"labels": self.labels})
        if path == "/messages":
            label = request.url.params["labelIds"]
            q = request.url.params["q"]
            self.queries.append(q)
            after = int(q.removeprefix("after:")) * 1000
            hits = sorted((m for m in self.messages.values()
                           if label in m["labelIds"] and int(m["internalDate"]) >= after),
                          key=lambda m: -int(m["internalDate"]))
            return httpx.Response(200, json={"messages": [{"id": m["id"]} for m in hits]} if hits else {})
        if path.startswith("/messages/"):
            assert request.url.params["format"] == "full"
            return httpx.Response(200, json=self.messages[path.split("/")[-1]])
        return httpx.Response(404)


@pytest.fixture
def gmail():
    fake = FakeGmail()
    fetchers.set_http_transport(httpx.MockTransport(fake.handle))
    yield fake
    fetchers.set_http_transport(None)


class PagedGmail:
    """Many messages in one label, served 100 per page, newest first, honouring `after:` / `before:`."""

    def __init__(self, times_ms: list[int]):
        self.messages = {f"m{i:04d}": t for i, t in enumerate(times_ms)}
        self.pages = 0

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/gmail/v1/users/me")
        if path == "/labels":
            return httpx.Response(200, json={"labels": [{"id": "INBOX", "name": "INBOX", "type": "system"}]})
        if path == "/messages":
            terms = dict(t.split(":", 1) for t in request.url.params["q"].split())
            lo, hi = int(terms["after"]) * 1000, int(terms.get("before", 10**12)) * 1000
            hits = sorted((g for g, t in self.messages.items() if lo <= t < hi), key=lambda g: -self.messages[g])
            start = int(request.url.params.get("pageToken") or 0)
            size = int(request.url.params["maxResults"])
            self.pages += 1
            body: dict = {"messages": [{"id": g} for g in hits[start:start + size]]}
            if start + size < len(hits):
                body["nextPageToken"] = str(start + size)
            return httpx.Response(200, json=body)
        gid = path.split("/")[-1]
        headers = [{"name": "From", "value": "a@b.com"}, {"name": "Subject", "value": gid},
                   {"name": "Message-ID", "value": f"<{gid}@x>"}]
        return httpx.Response(200, json={"id": gid, "labelIds": ["INBOX"], "internalDate": str(self.messages[gid]),
                                         "payload": {"mimeType": "text/plain", "headers": headers,
                                                     "body": {"data": _b64("hi")}}})


async def test_gmail_sync_reads_large_labels_oldest_first_without_gaps(monkeypatch):
    """More mail in the window than one listing holds: every message is still read, oldest first, and the
    cursor never moves past mail that wasn't fetched (newest-first truncation used to skip the oldest)."""
    monkeypatch.setattr(fetchers, "GMAIL_MAX_LIST", 150)
    now = int(datetime.now(UTC).timestamp() * 1000)
    times = [now - 5 * 3_600_000 + i * 60_000 for i in range(260)]    # one a minute, the last 5 hours
    fake = PagedGmail(times)
    fetchers.set_http_transport(httpx.MockTransport(fake.handle))

    class Access:
        access_token = "t"

    since = datetime.now(UTC) - timedelta(days=30)        # most of the window is empty
    cursor, seen = fetchers.Cursor(), []
    try:
        for _ in range(30):
            [res] = await fetchers.gmail_sync(Access(), ["INBOX"], {"INBOX": cursor}, since)
            got = [m.extra["internal_date"] for m in res.messages]
            assert got == sorted(got)
            seen.extend(m.external_id for m in res.messages)
            cursor = res.cursor
            if not res.more:
                break
    finally:
        fetchers.set_http_transport(None)
    assert fake.pages > 3
    assert [m.removeprefix("gmail:") for m in dict.fromkeys(seen)] == sorted(fake.messages)
    assert not res.more and cursor.last_internal_date == times[-1]


async def test_gmail_sync_with_labels(api, make_user, mail_port, gmail):
    owner, _, _, ws = await _office(api, make_user)
    base = f"/api/v1/workspaces/{ws['id']}/mailbox"
    acme = await api.req("POST", f"/api/v1/workspaces/{ws['id']}/projects", owner, 201, json={"name": "Acme"})
    await api.req("POST", f"{base}/rules", owner, 201, json={"field": "folder", "contains": "acme",
                                                              "project_id": acme["id"]})
    await api.req("POST", f"{base}/rules", owner, 201, json={"field": "from", "contains": "@acmeclient.com",
                                                              "project_id": acme["id"], "category": "follow_up"})
    folders = await api.req("GET", f"{base}/sync/gmail/folders", owner, 200)
    assert [f["name"] for f in folders] == ["INBOX", "Clients/Acme"]             # SPAM hidden
    await api.req("PUT", f"{base}/sync/gmail", owner, 200, json={"folders": ["Clients/Acme", "Missing"]})

    out = await api.req("POST", f"{base}/sync/gmail/run", owner, 200)
    assert out["inserted"] == 3 and out["routed"] == 2 and out["fetched"] == 4, out   # g2 in two labels
    assert out["ok"] is False and "Missing" in out["message"]                    # unknown label reported
    items = {m["subject"]: m for m in (await api.req("GET", f"{base}/messages", owner, 200))["items"]}
    assert items["Kick-off"]["category"] == "follow_up" and items["Kick-off"]["project_id"] == acme["id"]
    assert items["Kick-off"]["body_text"] == "Agenda attached" and items["Kick-off"]["source"] == "gmail"
    assert items["Mockups"]["project_id"] == acme["id"]                         # via the Clients/Acme label
    assert items["News"]["project_id"] is None and items["News"]["body_text"] == "Body of News"

    # incremental: the next query starts at the newest internalDate seen; nothing new is inserted
    gmail.queries.clear()
    out = await api.req("POST", f"{base}/sync/gmail/run", owner, 200)
    assert out["inserted"] == 0
    newest = max(int(m["internalDate"]) for m in gmail.messages.values()) // 1000
    assert f"after:{newest}" in gmail.queries
    gmail.add("g4", ["INBOX"], "<g4@x>", "pat@acmeclient.com", "Sign-off", int(datetime.now(UTC).timestamp() * 1000))
    out = await api.req("POST", f"{base}/sync/gmail/run", owner, 200)
    assert out["inserted"] == 1 and out["routed"] == 1
