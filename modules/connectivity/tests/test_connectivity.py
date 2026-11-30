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


def test_seal_requires_some_secret(unconfigured, monkeypatch):
    for name in ("supabase_service_role_key", "join_code_pepper", "supabase_jwt_secret"):
        monkeypatch.setattr(unconfigured, name, "")
    assert crypto.encryption_configured() is False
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
    # The encryption key is derived from a server secret, so only the (optional) env fallback is missing.
    assert by_key["onedrive"]["missing_env"] == ["MS_CLIENT_ID", "MS_CLIENT_SECRET"]
    assert by_key["onedrive"]["app_credentials"]["source"] is None
    assert [f["key"] for f in by_key["onedrive"]["setup"]["fields"]] == ["client_id", "client_secret", "tenant"]
    assert any("{redirect_uri}" in step for step in by_key["gmail"]["setup"]["steps"])
    assert by_key["hostinger_mail"]["configured"] is True and by_key["hostinger_mail"]["missing_env"] == []
    assert by_key["hostinger_mail"]["setup"] is None
    assert all(r["connection"] is None for r in rows)

    seen = await api.req("GET", f"{_base(ws)}/providers", viewer, 200)
    assert all(r["missing_env"] == [] for r in seen)          # env names only for managers
    assert all(r["app_credentials"] is None for r in seen)
    await api.req("GET", f"{_base(ws)}/providers", outsider, 404)

    # Not configured: authorize refuses instead of pretending.
    r = await api.req("POST", f"{_base(ws)}/onedrive/authorize", owner, 409)
    assert "Settings → Connectivity" in r["detail"]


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
def _ms_routes(routes, *, refresh_token="ms-refresh-1", access="ms-access-1", tenant="common", client_id="ms-id",
               client_secret="ms-sec", redirect="http://app.test/connect/callback"):
    def token(request: httpx.Request) -> httpx.Response:
        form = parse_qs(request.content.decode())
        assert form["client_id"] == [client_id] and form["client_secret"] == [client_secret]
        if form["grant_type"] == ["authorization_code"]:
            assert form["code"] == ["the-code"]
            assert form["redirect_uri"] == [redirect]
            assert len(form["code_verifier"][0]) >= 43
            return httpx.Response(200, json={"access_token": access, "refresh_token": refresh_token,
                                             "expires_in": 3600, "scope": "User.Read Files.ReadWrite"})
        assert form["grant_type"] == ["refresh_token"]
        return httpx.Response(200, json={"access_token": "ms-access-2", "expires_in": 3600})

    routes[("POST", f"login.microsoftonline.com/{tenant}/oauth2/v2.0/token")] = token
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


async def test_mail_access_port(api, make_user, configured, monkeypatch, graph_mock):
    """Port for mail sync: decrypted IMAP credentials for Hostinger, a valid token for Gmail; never via HTTP."""
    from aayama_api.core.db import get_engine
    from aayama_api.sdk import DomainError

    logins: list = []
    monkeypatch.setattr(mail.imaplib, "IMAP4_SSL", _fake_imap("imap-pass", logins))
    monkeypatch.setattr(mail.socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("93.184.216.34", 993))])
    owner, _, viewer, _, ws = await _office(api, make_user)
    wid = uuid.UUID(ws["id"])
    port = get_registry().get_port("connectivity")
    async with get_engine().begin() as c:
        with pytest.raises(DomainError) as exc:
            await port.mail_access(c, wid, "hostinger_mail")
        assert exc.value.code == "connection-unavailable"
        with pytest.raises(DomainError):
            await port.mail_access(c, wid, "onedrive")            # not a mail provider

    await api.req("POST", f"{_base(ws)}/hostinger_mail/credentials", owner, 200,
                  json={"email": "me@example.com", "password": "imap-pass"})
    routes, _ = graph_mock
    routes[("POST", "oauth2.googleapis.com/token")] = lambda r: httpx.Response(
        200, json={"access_token": "g-acc", "refresh_token": "g-ref", "expires_in": 3599})
    routes[("GET", "gmail.googleapis.com/gmail/v1/users/me/profile")] = lambda r: httpx.Response(
        200, json={"emailAddress": "me@gmail.com"})
    state, _ = await _authorize(api, owner, ws, "gmail")
    await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200, json={"state": state, "code": "ok"})

    async with get_engine().begin() as c:
        h = await port.mail_access(c, wid, "hostinger_mail")
        assert (h.imap_host, h.imap_port, h.username, h.password) == ("imap.hostinger.com", 993, "me@example.com",
                                                                     "imap-pass")
        assert "imap-pass" not in repr(h)
        g = await port.mail_access(c, wid, "gmail")
        assert g.access_token == "g-acc" and g.account_email == "me@gmail.com" and g.password is None
    assert "imap-pass" not in json.dumps(await api.req("GET", f"{_base(ws)}/providers", viewer, 200))


# --------------------------------------------------------------------------- encryption key fallback
def _v1_fernet(raw: str):
    """The original key derivation (explicit CONNECTIVITY_ENCRYPTION_KEY) — rows stored before must still open."""
    import base64

    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=b"aayama-connectivity",
               info=b"connection-secrets-v1").derive(raw.encode())
    return Fernet(base64.urlsafe_b64encode(key))


def test_key_derived_from_server_secret_when_env_key_unset(unconfigured, monkeypatch):
    ws = uuid.uuid4()
    monkeypatch.setattr(unconfigured, "supabase_service_role_key", "")
    monkeypatch.setattr(unconfigured, "join_code_pepper", "pepper-for-derivation-tests")
    assert crypto.key_source() == "JOIN_CODE_PEPPER" and crypto.encryption_configured()
    derived_token = crypto.seal(ws, "gmail", {"refresh_token": "r-1"})
    assert crypto.unseal(ws, "gmail", derived_token) == {"refresh_token": "r-1"}
    # Distinct label: the derived key is not simply the v1 derivation of the same secret.
    with pytest.raises(Exception):  # noqa: B017,PT011 - InvalidToken
        _v1_fernet("pepper-for-derivation-tests").decrypt(derived_token.encode())

    # Service-role key preferred when set; values sealed with the earlier derived key still open.
    monkeypatch.setattr(unconfigured, "supabase_service_role_key", "service-role-key-abcdefghijklmnop")
    assert crypto.key_source() == "SUPABASE_SERVICE_ROLE_KEY"
    assert crypto.unseal(ws, "gmail", derived_token)["refresh_token"] == "r-1"

    # Production never trusts the built-in dev pepper default.
    monkeypatch.setattr(unconfigured, "supabase_service_role_key", "")
    monkeypatch.setattr(unconfigured, "supabase_jwt_secret", "")
    monkeypatch.setattr(unconfigured, "join_code_pepper", "dev-pepper-change-me")
    monkeypatch.setattr(unconfigured, "app_env", "production")
    assert crypto.encryption_configured() is False


def test_explicit_env_key_stays_backward_compatible(configured):
    ws = uuid.uuid4()
    # A row written by the previous release (explicit key, v1 derivation) still opens.
    old = _v1_fernet(KEY).encrypt(json.dumps({"ws": str(ws), "p": "onedrive", "s": {"refresh_token": "old"}}).encode())
    assert crypto.unseal(ws, "onedrive", old.decode()) == {"refresh_token": "old"}
    assert crypto.key_source() == "CONNECTIVITY_ENCRYPTION_KEY"
    # New values are sealed with the explicit key (old releases could read them too).
    token = crypto.seal(ws, "onedrive", {"refresh_token": "new"})
    assert json.loads(_v1_fernet(KEY).decrypt(token.encode()))["s"] == {"refresh_token": "new"}


# --------------------------------------------------------------------------- redirect URI allow-list
def test_redirect_origin_allow_list(configured, monkeypatch):
    from modules.connectivity.backend import providers

    monkeypatch.setattr(configured, "cors_origins", ["https://aayama.example.com", "http://localhost:3000", "*"])
    ok = providers.checked_redirect_uri
    assert ok(None) == "http://app.test/connect/callback"
    assert ok("https://aayama.example.com/connect/callback") == "https://aayama.example.com/connect/callback"
    assert ok("https://AAYAMA.example.com:443/connect/callback") == "https://aayama.example.com/connect/callback"
    assert ok("http://localhost:3000/connect/callback") == "http://localhost:3000/connect/callback"
    for bad in ("https://evil.example.org/connect/callback", "https://aayama.example.com.evil.org/connect/callback",
                "http://aayama.example.com/connect/callback", "https://aayama.example.com/other",
                "https://aayama.example.com/connect/callback?next=x", "https://aayama.example.com/connect/callback#x",
                "https://u:p@aayama.example.com/connect/callback", "javascript:alert(1)//connect/callback",
                "http://localhost:3001/connect/callback", "https://aayama.example.com:x/connect/callback"):
        assert ok(bad) is None, bad


async def test_authorize_uses_allowed_web_origin(api, make_user, configured, graph_mock, monkeypatch):
    monkeypatch.setattr(configured, "cors_origins", ["https://aayama.example.com"])
    routes, _ = graph_mock
    _ms_routes(routes, redirect="https://aayama.example.com/connect/callback")
    owner, _, _, _, ws = await _office(api, make_user)
    r = await api.req("POST", f"{_base(ws)}/onedrive/authorize", owner, 422,
                      json={"redirect_uri": "https://evil.example.org/connect/callback"})
    assert "APP_BASE_URL" in r["detail"]
    out = await api.req("POST", f"{_base(ws)}/onedrive/authorize", owner, 200,
                        json={"redirect_uri": "https://aayama.example.com/connect/callback"})
    q = parse_qs(urlsplit(out["authorization_url"]).query)
    assert q["redirect_uri"] == ["https://aayama.example.com/connect/callback"]
    # The code exchange sends the same redirect URI the sign-in started with (asserted in the token route).
    done = await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200,
                         json={"state": q["state"][0], "code": "the-code"})
    assert done["connected"] is True, done


# --------------------------------------------------------------------------- app credentials
DB_APP = {"client_id": "db-client-id-7a1f", "client_secret": "db-secret-value-xyz", "tenant": "contoso.onmicrosoft.com"}


async def test_app_credentials_crud_permissions_and_secrecy(api, make_user, unconfigured):
    from aayama_api.core.db import get_engine

    owner, editor, viewer, outsider, ws = await _office(api, make_user)
    url = f"{_base(ws)}/onedrive/app-credentials"
    for u in (editor, viewer):
        await api.req("PUT", url, u, 403, json={"values": DB_APP})
        await api.req("DELETE", url, u, 403)
    await api.req("PUT", url, outsider, 404, json={"values": DB_APP})
    await api.req("PUT", f"{_base(ws)}/hostinger_mail/app-credentials", owner, 422, json={"values": {}})
    await api.req("PUT", f"{_base(ws)}/nope/app-credentials", owner, 404, json={"values": {}})
    await api.req("PUT", url, owner, 422, json={"values": {**DB_APP, "extra": "x"}})
    await api.req("PUT", url, owner, 422, json={"values": {"client_id": "db-client-id-7a1f"}})   # secret missing
    await api.req("PUT", url, owner, 422, json={"values": {**DB_APP, "tenant": "x/../evil"}})
    await api.req("PUT", url, owner, 422, json={"values": {**DB_APP, "client_id": "has space"}})
    await api.req("DELETE", url, owner, 404)

    out = await api.req("PUT", url, owner, 200, json={"values": DB_APP})
    assert out["configured"] is True
    app = out["app_credentials"]
    assert app["source"] == "workspace" and app["stored"] is True
    vals = {f["key"]: f for f in app["fields"]}
    assert vals["client_id"] == {"key": "client_id", "set": True, "value": "…7a1f"}
    assert vals["client_secret"] == {"key": "client_secret", "set": True, "value": None}
    assert vals["tenant"]["value"] == "contoso.onmicrosoft.com"
    for who in (owner, viewer):
        body = json.dumps(await api.req("GET", f"{_base(ws)}/providers", who, 200))
        assert "db-secret-value-xyz" not in body and "db-client-id-7a1f" not in body
    seen = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", viewer, 200)}
    assert seen["onedrive"]["configured"] is True and seen["onedrive"]["app_credentials"] is None
    async with get_engine().begin() as c:
        stored = (await c.exec_driver_sql(
            f"select secret, config::text from connectivity.app_credentials where workspace_id = '{ws['id']}'")).one()
    assert "db-secret-value-xyz" not in stored[0] and "db-secret-value-xyz" not in stored[1]

    # Empty secret keeps the stored one; other values can change.
    out = await api.req("PUT", url, owner, 200, json={"values": {"client_id": "db-client-id-7a1f", "tenant": ""}})
    vals = {f["key"]: f for f in out["app_credentials"]["fields"]}
    assert vals["client_secret"]["set"] is True and vals["tenant"]["set"] is False

    await api.req("DELETE", url, owner, 204)
    rows = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}
    assert rows["onedrive"]["configured"] is False and rows["onedrive"]["app_credentials"]["stored"] is False


async def test_workspace_credentials_win_over_env_and_drive_the_flow(api, make_user, configured, graph_mock):
    """Env has ms-id/ms-sec; the workspace stores its own app. Authorize, exchange and refresh all use the
    workspace values (tenant included); changing only the secret keeps the connection, a new client id
    asks for a reconnect."""
    from aayama_api.core.db import get_engine

    routes, calls = graph_mock
    _ms_routes(routes, tenant="contoso.onmicrosoft.com", client_id=DB_APP["client_id"],
               client_secret=DB_APP["client_secret"])
    owner, _, _, _, ws = await _office(api, make_user)
    url = f"{_base(ws)}/onedrive/app-credentials"
    rows = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}
    assert rows["onedrive"]["app_credentials"]["source"] == "env"       # env fallback in use
    assert rows["onedrive"]["missing_env"] == []

    out = await api.req("PUT", url, owner, 200, json={"values": DB_APP})
    assert out["app_credentials"]["source"] == "workspace"
    state, q = await _authorize(api, owner, ws)
    assert q["client_id"] == [DB_APP["client_id"]]
    assert "/contoso.onmicrosoft.com/" in urlsplit(
        (await api.req("POST", f"{_base(ws)}/onedrive/authorize", owner, 200))["authorization_url"]).path
    done = await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200, json={"state": state, "code": "the-code"})
    assert done["connected"] is True, done

    port = get_registry().get_port("connectivity")
    wid = uuid.UUID(ws["id"])
    async with get_engine().begin() as c:
        await c.exec_driver_sql("update connectivity.connections set token_expires_at = now() - interval '1 minute' "
                                f"where workspace_id = '{ws['id']}'")
        assert await port.access_token(c, wid, "onedrive") == "ms-access-2"     # refresh with db credentials
    assert any(r.url.path.endswith("/token") for r in calls)

    # New secret, same client id -> still connected.
    await api.req("PUT", url, owner, 200, json={"values": {**DB_APP, "client_secret": "rotated-secret"}})
    rows = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}
    assert rows["onedrive"]["connection"]["status"] == "connected"
    # Different client id -> the connection needs a reconnect.
    await api.req("PUT", url, owner, 200, json={"values": {**DB_APP, "client_id": "another-client-0001"}})
    conn = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}["onedrive"]["connection"]
    assert conn["status"] == "error" and "Connect again" in conn["last_error"]

    # Removing the workspace app falls back to the env app.
    await api.req("DELETE", url, owner, 204)
    rows = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}
    assert rows["onedrive"]["configured"] is True and rows["onedrive"]["app_credentials"]["source"] == "env"


async def test_resaving_unreadable_app_credentials_keeps_connection(api, make_user, configured, graph_mock):
    """The stored secret can't be decrypted any more (the row is unusable); re-entering the same client id
    is not a different app, so the connection is not marked for a reconnect."""
    from aayama_api.core.db import get_engine

    routes, _ = graph_mock
    _ms_routes(routes, tenant="contoso.onmicrosoft.com", client_id=DB_APP["client_id"],
               client_secret=DB_APP["client_secret"])
    owner, _, _, _, ws = await _office(api, make_user)
    url = f"{_base(ws)}/onedrive/app-credentials"
    await api.req("PUT", url, owner, 200, json={"values": DB_APP})
    state, _ = await _authorize(api, owner, ws)
    assert (await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200,
                          json={"state": state, "code": "the-code"}))["connected"] is True
    async with get_engine().begin() as c:
        await c.exec_driver_sql("update connectivity.app_credentials set secret = 'not-a-sealed-value' "
                                f"where workspace_id = '{ws['id']}'")
    rows = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}
    assert rows["onedrive"]["app_credentials"]["error"]
    await api.req("PUT", url, owner, 200, json={"values": DB_APP})
    conn = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}["onedrive"]["connection"]
    assert conn["status"] == "connected"


async def test_removing_app_credentials_without_fallback_blocks_tokens(api, make_user, unconfigured, graph_mock,
                                                                       monkeypatch):
    from aayama_api.core.db import get_engine
    from aayama_api.sdk import DomainError

    monkeypatch.setattr(unconfigured, "app_base_url", "http://app.test")
    routes, _ = graph_mock
    _ms_routes(routes, tenant="contoso.onmicrosoft.com", client_id=DB_APP["client_id"],
               client_secret=DB_APP["client_secret"])
    owner, _, _, _, ws = await _office(api, make_user)
    await api.req("PUT", f"{_base(ws)}/onedrive/app-credentials", owner, 200, json={"values": DB_APP})
    state, _ = await _authorize(api, owner, ws)
    assert (await api.req("POST", f"{_base(ws)}/oauth/callback", owner, 200,
                          json={"state": state, "code": "the-code"}))["connected"] is True
    await api.req("DELETE", f"{_base(ws)}/onedrive/app-credentials", owner, 204)
    rows = {r["key"]: r for r in await api.req("GET", f"{_base(ws)}/providers", owner, 200)}
    assert rows["onedrive"]["connection"]["status"] == "error"
    port = get_registry().get_port("connectivity")
    async with get_engine().begin() as c:
        with pytest.raises(DomainError) as exc:
            await port.access_token(c, uuid.UUID(ws["id"]), "onedrive")
    assert exc.value.code == "connection-unavailable"
