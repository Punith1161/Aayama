# ruff: noqa: S105, S106, S107  (fake test credentials)
"""Connectivity: provider registry/status, sealing, permissions, OAuth state + PKCE, token exchange and
refresh (httpx mocked), Hostinger IMAP verification (imaplib mocked). No real external calls."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from aayama_api.sdk import get_registry, get_settings
from modules.connectivity.backend import crypto, mail, oauth

KEY = "unit-test-connectivity-key-0123456789"


@pytest.fixture
def configured(monkeypatch):
    s = get_settings()
    for name, value in {"connectivity_encryption_key": KEY, "google_client_id": "g-id", "google_client_secret": "g-sec",
                        "ms_client_id": "ms-id", "ms_client_secret": "ms-sec", "ms_tenant": "",
                        "app_base_url": "http://app.test"}.items():
        monkeypatch.setattr(s, name, value)
    return s


@pytest.fixture
def unconfigured(monkeypatch):
    s = get_settings()
    for name in ("connectivity_encryption_key", "google_client_id", "google_client_secret", "ms_client_id",
                 "ms_client_secret"):
        monkeypatch.setattr(s, name, "")
    return s


@pytest.fixture
def graph_mock():
    """Installs a MockTransport; tests register handlers in `routes` keyed by (method, host+path)."""
    calls: list[httpx.Request] = []
    routes: dict[tuple[str, str], object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        fn = routes.get((request.method, request.url.host + request.url.path))
        if fn is None:
            return httpx.Response(404, json={"error": {"code": "itemNotFound"}})
        return fn(request)  # type: ignore[operator]

    oauth.set_http_transport(httpx.MockTransport(handler))
    yield routes, calls
    oauth.set_http_transport(None)


async def _office(api, make_user):
    owner, editor, viewer, outsider = (await make_user("own"), await make_user("ed"), await make_user("vw"),
                                       await make_user("out"))
    org = await api.create_org(owner, "Conn Org")
    ws = await api.create_workspace(owner, "Conn Office", org_id=org["id"], modules=["projects"])
    for u, role in ((editor, "editor"), (viewer, "viewer")):
        await api.join(u, org["join_code"]["code"])
        await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                      json={"user_id": str(u.id), "role": role})
    ws["_join_code"] = org["join_code"]["code"]
    return owner, editor, viewer, outsider, ws


def _base(ws):
    return f"/api/v1/workspaces/{ws['id']}/connectivity"


# --------------------------------------------------------------------------- pure
def test_seal_round_trip_and_binding(configured):
    ws, other = uuid.uuid4(), uuid.uuid4()
    token = crypto.seal(ws, "onedrive", {"refresh_token": "r-123"})
    assert "r-123" not in token
    assert crypto.unseal(ws, "onedrive", token) == {"refresh_token": "r-123"}
    with pytest.raises(crypto.SealError):
        crypto.unseal(other, "onedrive", token)          # copied onto another workspace's row
    with pytest.raises(crypto.SealError):
        crypto.unseal(ws, "gmail", token)                 # or another provider
    with pytest.raises(crypto.SealError):
        crypto.unseal(ws, "onedrive", token[:-4] + "AAAA")


def test_seal_requires_key(unconfigured):
    with pytest.raises(crypto.SealError):
        crypto.seal(uuid.uuid4(), "gmail", {"x": 1})


def test_pkce_challenge_is_s256():
    # RFC 7636 appendix B test vector
    assert oauth.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_mail_host_guard():
    assert mail.valid_hostname("imap.hostinger.com") == "imap.hostinger.com"
    for bad in ("127.0.0.1", "localhost", "intranet", "mail.internal", "a..b.com", "x.local"):
        assert mail.valid_hostname(bad) is None
    with pytest.raises(mail.MailCheckFailed):
        mail.servers("imap.hostinger.com", 143, None, None)
    with pytest.raises(mail.MailCheckFailed):
        mail.servers("10.0.0.1", None, None, None)
    assert mail.servers(None, None, None, 587).smtp_port == 587


# --------------------------------------------------------------------------- status + permissions
async def test_system_module_enabled_and_provider_status(api, make_user, unconfigured):
    owner, _, viewer, outsider, ws = await _office(api, make_user)
    assert get_registry().get("connectivity").manifest.system
    mods = await api.req("GET", f"/api/v1/workspaces/{ws['id']}/modules", owner, 200)
    assert next(m for m in mods if m["key"] == "connectivity")["status"] == "enabled"

    rows = await api.req("GET", f"{_base(ws)}/providers", owner, 200)
    by_key = {r["key"]: r for r in rows}
    assert set(by_key) >= {"gmail", "hostinger_mail", "onedrive"}
    assert by_key["onedrive"]["configured"] is False
    assert by_key["onedrive"]["missing_env"] == ["CONNECTIVITY_ENCRYPTION_KEY", "MS_CLIENT_ID", "MS_CLIENT_SECRET"]
    assert by_key["hostinger_mail"]["missing_env"] == ["CONNECTIVITY_ENCRYPTION_KEY"]
    assert all(r["connection"] is None for r in rows)

    seen = await api.req("GET", f"{_base(ws)}/providers", viewer, 200)
    assert all(r["missing_env"] == [] for r in seen)          # env names only for managers
    await api.req("GET", f"{_base(ws)}/providers", outsider, 404)

    # Not configured: authorize refuses instead of pretending.
    r = await api.req("POST", f"{_base(ws)}/onedrive/authorize", owner, 409)
    assert "MS_CLIENT_ID" in r["detail"]


async def test_manage_requires_manager(api, make_user, configured):
    owner, editor, viewer, outsider, ws = await _office(api, make_user)
    for u in (editor, viewer):
        await api.req("POST", f"{_base(ws)}/onedrive/authorize", u, 403)
        await api.req("POST", f"{_base(ws)}/hostinger_mail/credentials", u, 403,
                      json={"email": "a@b.com", "password": "x"})
        await api.req("DELETE", f"{_base(ws)}/gmail", u, 403)
    await api.req("POST", f"{_base(ws)}/onedrive/authorize", outsider, 404)
    await api.req("POST", f"{_base(ws)}/nope/authorize", owner, 404)
    await api.req("POST", f"{_base(ws)}/hostinger_mail/authorize", owner, 422)


# --------------------------------------------------------------------------- OAuth
def _ms_routes(routes, *, refresh_token="ms-refresh-1", access="ms-access-1"):
    def token(request: httpx.Request) -> httpx.Response:
        form = parse_qs(request.content.decode())
        if form["grant_type"] == ["authorization_code"]:
            assert form["code"] == ["the-code"]
            assert form["client_secret"] == ["ms-sec"]
            assert form["redirect_uri"] == ["http://app.test/connect/callback"]
            assert len(form["code_verifier"][0]) >= 43
            return httpx.Response(200, json={"access_token": access, "refresh_token": refresh_token,
                                             "expires_in": 3600, "scope": "User.Read Files.ReadWrite"})
        assert form["grant_type"] == ["refresh_token"]
        return httpx.Response(200, json={"access_token": "ms-access-2", "expires_in": 3600})

    routes[("POST", "login.microsoftonline.com/common/oauth2/v2.0/token")] = token
    routes[("GET", "graph.microsoft.com/v1.0/me")] = lambda r: httpx.Response(
        200, json={"displayName": "Asha", "mail": "asha@contoso.com"})
    routes[("GET", "graph.microsoft.com/v1.0/me/drive")] = lambda r: httpx.Response(
        200, json={"id": "drive-1", "driveType": "business", "webUrl": "https://contoso-my.sharepoint.com/x"})


async def _authorize(api, owner, ws, provider="onedrive"):
    out = await api.req("POST", f"{_base(ws)}/{provider}/authorize", owner, 200)
    q = parse_qs(urlsplit(out["authorization_url"]).query)
    assert q["code_challenge_method"] == ["S256"]
    assert q["redirect_uri"] == ["http://app.test/connect/callback"]
    state = q["state"][0]
    assert state.startswith(f"{ws['id']}.")
    return state, q


async def test_onedrive_oauth_connect_refresh_and_disconnect(api, make_user, configured, graph_mock):
    routes, calls = graph_mock
    _ms_routes(routes)
    owner, _, viewer, _, ws = await _office(api, make_user)
    state, q = await _authorize(api, owner, ws)
    assert "offline_access" in q["scope"][0] and "Files.ReadWrite" in q["scope"][0]

    out = await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200, json={"state": state, "code": "the-code"})
    assert out["connected"] is True and out["workspace_slug"] == ws["slug"] and out["provider"] == "onedrive"
    # Single use
    await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 422, json={"state": state, "code": "the-code"})

    rows = await api.req("GET", f"{_base(ws)}/providers", viewer, 200)
    conn = next(r for r in rows if r["key"] == "onedrive")["connection"]
    assert conn["status"] == "connected" and conn["account_email"] == "asha@contoso.com"
    body = json.dumps(rows)
    assert "ms-refresh-1" not in body and "ms-access-1" not in body and "drive-1" not in body

    # Port: valid token now; refreshed automatically once it has expired.
    from aayama_api.core.db import get_engine

    port = get_registry().get_port("connectivity")
    async with get_engine().begin() as c:
        assert await port.access_token(c, uuid.UUID(ws["id"]), "onedrive") == "ms-access-1"
        info = await port.connection(c, uuid.UUID(ws["id"]), "onedrive")
        assert info.settings["drive_id"] == "drive-1"
        await c.exec_driver_sql(
            "update connectivity.connections set token_expires_at = now() - interval '1 minute' "
            f"where workspace_id = '{ws['id']}'")
        assert await port.access_token(c, uuid.UUID(ws["id"]), "onedrive") == "ms-access-2"
        secret = await c.exec_driver_sql(
            f"select secret, token_expires_at from connectivity.connections where workspace_id = '{ws['id']}'")
        sealed, expires = secret.one()
        assert "ms-refresh-1" not in sealed
        assert crypto.unseal(uuid.UUID(ws["id"]), "onedrive", sealed)["refresh_token"] == "ms-refresh-1"
        assert expires > datetime.now(UTC) + timedelta(minutes=30)

    t = await api.req("POST", f"{_base(ws)}/onedrive/test", owner, 200)
    assert t["ok"] is True

    await api.req("DELETE", f"{_base(ws)}/onedrive", owner, 204)
    rows = await api.req("GET", f"{_base(ws)}/providers", owner, 200)
    assert next(r for r in rows if r["key"] == "onedrive")["connection"] is None
    await api.req("DELETE", f"{_base(ws)}/onedrive", owner, 404)
    assert all("token" not in str(c.url) for c in calls if c.method == "GET")


async def test_state_validation(api, make_user, configured, graph_mock):
    routes, _ = graph_mock
    _ms_routes(routes)
    owner, _, _, _, ws = await _office(api, make_user)
    other_manager = await make_user("mgr2")
    ws2 = await api.create_workspace(other_manager, "Other")

    state, _ = await _authorize(api, owner, ws)
    # tampered / unknown state
    await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 422,
                  json={"state": f"{ws['id']}.forged-state-value", "code": "the-code"})
    # state posted to another workspace
    await api.req("POST", f"{_base(ws2)}/oauth/callback", other_manager, 422, json={"state": state, "code": "x"})

    # bound to the user who started it
    co_manager = await make_user("mgr")
    await api.join(co_manager, ws["_join_code"])
    await api.req("POST", f"/api/v1/workspaces/{ws['id']}/members", owner, 201,
                  json={"user_id": str(co_manager.id), "role": "manager"})
    await api.req("POST", f"{_base(ws)}/oauth/callback", co_manager, 422, json={"state": state, "code": "x"})
    state, _ = await _authorize(api, owner, ws)

    # provider error (user cancelled) consumes the state and reports it
    out = await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200, json={"state": state, "error": "access_denied"})
    assert out["connected"] is False and "cancelled" in out["message"]

    # expired state
    state, _ = await _authorize(api, owner, ws)
    from aayama_api.core.db import get_engine

    async with get_engine().begin() as c:
        await c.exec_driver_sql("update connectivity.oauth_states set expires_at = now() - interval '1 second'")
    out = await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200, json={"state": state, "code": "the-code"})
    assert out["connected"] is False and "expired" in out["message"]


async def test_gmail_exchange_failure_is_reported(api, make_user, configured, graph_mock):
    routes, _ = graph_mock
    routes[("POST", "oauth2.googleapis.com/token")] = lambda r: httpx.Response(400, json={"error": "invalid_grant"})
    owner, _, _, _, ws = await _office(api, make_user)
    state, q = await _authorize(api, owner, ws, "gmail")
    assert "https://www.googleapis.com/auth/gmail.readonly" in q["scope"][0]
    assert q["access_type"] == ["offline"]
    out = await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200, json={"state": state, "code": "bad"})
    assert out["connected"] is False and "invalid_grant" in out["message"]
    rows = await api.req("GET", f"{_base(ws)}/providers", owner, 200)
    assert next(r for r in rows if r["key"] == "gmail")["connection"] is None


async def test_gmail_connect(api, make_user, configured, graph_mock):
    routes, _ = graph_mock
    routes[("POST", "oauth2.googleapis.com/token")] = lambda r: httpx.Response(
        200, json={"access_token": "g-acc", "refresh_token": "g-ref", "expires_in": 3599,
                   "scope": "openid email https://www.googleapis.com/auth/gmail.readonly"})
    routes[("GET", "gmail.googleapis.com/gmail/v1/users/me/profile")] = lambda r: httpx.Response(
        200, json={"emailAddress": "me@gmail.com", "messagesTotal": 5})
    revoked: list[str] = []
    routes[("POST", "oauth2.googleapis.com/revoke")] = lambda r: (revoked.append(r.content.decode()),
                                                                   httpx.Response(200))[1]
    owner, _, _, _, ws = await _office(api, make_user)
    state, _ = await _authorize(api, owner, ws, "gmail")
    out = await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200, json={"state": state, "code": "ok"})
    assert out["connected"] is True and "me@gmail.com" in out["message"]
    await api.req("DELETE", f"{_base(ws)}/gmail", owner, 204)
    assert revoked and "g-ref" in revoked[0]


# --------------------------------------------------------------------------- Hostinger
class FakeSock:
    def __init__(self, ip):
        self.ip = ip

    def getpeername(self):
        return (self.ip, 993)


def _fake_imap(password_ok: str, logins: list):
    class FakeIMAP:
        def __init__(self, host, port, ssl_context=None, timeout=None):
            self.host, self.port = host, port
            self.sock = FakeSock("93.184.216.34")

        def login(self, user, password):
            logins.append((self.host, self.port, user))
            if password != password_ok:
                raise mail.imaplib.IMAP4.error("AUTHENTICATIONFAILED")

        def select(self, *_a, **_k):
            return ("OK", [b"1"])

        def logout(self):
            return ("BYE", [])

    return FakeIMAP


async def test_hostinger_credentials(api, make_user, configured, monkeypatch):
    logins: list = []
    monkeypatch.setattr(mail.imaplib, "IMAP4_SSL", _fake_imap("right-pass", logins))
    monkeypatch.setattr(mail.socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("93.184.216.34", 993))])
    owner, _, viewer, _, ws = await _office(api, make_user)
    url = f"{_base(ws)}/hostinger_mail/credentials"

    r = await api.req("POST", url, owner, 422, json={"email": "me@example.com", "password": "wrong"})
    assert "rejected" in r["detail"] and "wrong" not in json.dumps(r)
    r = await api.req("POST", url, owner, 422, json={"email": "me@example.com", "password": "x",
                                                      "imap_host": "127.0.0.1"})
    out = await api.req("POST", url, owner, 200, json={"email": "me@example.com", "password": "right-pass"})
    assert out["connection"]["status"] == "connected"
    assert out["connection"]["details"]["imap_host"] == "imap.hostinger.com"
    assert logins[-1] == ("imap.hostinger.com", 993, "me@example.com")
    assert "right-pass" not in json.dumps(await api.req("GET", f"{_base(ws)}/providers", viewer, 200))

    t = await api.req("POST", f"{_base(ws)}/hostinger_mail/test", owner, 200)
    assert t["ok"] is True
    # password changed at the provider: test reports and stores the error, never raises
    monkeypatch.setattr(mail.imaplib, "IMAP4_SSL", _fake_imap("new-pass", logins))
    t = await api.req("POST", f"{_base(ws)}/hostinger_mail/test", owner, 200)
    assert t["ok"] is False and t["provider"]["connection"]["status"] == "error"

    # private address after DNS: refused before any login
    n = len(logins)
    monkeypatch.setattr(mail.socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("10.0.0.5", 993))])
    await api.req("POST", url, owner, 422, json={"email": "me@example.com", "password": "new-pass"})
    assert len(logins) == n
