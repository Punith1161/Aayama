"""OAuth 2.0 authorization-code flow with PKCE (S256), token refresh and identity checks.

All outbound HTTP goes through `http_client()` so tests can swap in an `httpx.MockTransport`.
Never log token values; error messages carry only provider error codes.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import httpx

from .providers import GMAIL, ONEDRIVE, AppCredentials, oauth_config

TIMEOUT = httpx.Timeout(15.0, connect=5.0)
_transport: httpx.AsyncBaseTransport | None = None


def set_http_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    """Tests: route every outbound call through a mock transport."""
    global _transport
    _transport = transport


def http_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=TIMEOUT, transport=_transport)


class OAuthFailure(Exception):
    """The provider refused (bad code, revoked grant, missing scope, ...). Message is safe to show."""

    def __init__(self, message: str, *, reconnect: bool = False) -> None:
        super().__init__(message)
        self.reconnect = reconnect


@dataclass
class TokenSet:
    access_token: str
    refresh_token: str | None
    expires_at: datetime | None
    scopes: list[str] = field(default_factory=list)


@dataclass
class Identity:
    email: str | None
    name: str | None
    settings: dict[str, Any] = field(default_factory=dict)


# --------------------------------------------------------------------------- PKCE + URL
def new_state() -> str:
    return secrets.token_urlsafe(32)


def new_verifier() -> str:
    return secrets.token_urlsafe(64)[:96]


def challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def hash_state(state: str) -> str:
    return hashlib.sha256(state.encode()).hexdigest()


def authorization_url(provider: str, state: str, verifier: str, app: AppCredentials, redirect_uri: str) -> str:
    cfg = oauth_config(provider, app.values)
    params = {
        "client_id": app.client_id, "response_type": "code", "redirect_uri": redirect_uri,
        "scope": " ".join(cfg.scopes), "state": state,
        "code_challenge": challenge(verifier), "code_challenge_method": "S256",
        **cfg.extra_authorize_params,
    }
    return f"{cfg.authorize_url}?{urlencode(params)}"


# --------------------------------------------------------------------------- tokens
def _token_set(data: dict[str, Any], previous_refresh: str | None = None) -> TokenSet:
    access = data.get("access_token")
    if not isinstance(access, str) or not access:
        raise OAuthFailure("The provider did not return an access token")
    expires_in = data.get("expires_in")
    expires_at = (datetime.now(UTC) + timedelta(seconds=int(expires_in))) if expires_in else None
    scope = data.get("scope") or ""
    return TokenSet(access_token=access, refresh_token=data.get("refresh_token") or previous_refresh,
                    expires_at=expires_at, scopes=[s for s in str(scope).split(" ") if s])


async def _token_request(provider: str, app: AppCredentials, form: dict[str, str]) -> dict[str, Any]:
    cfg = oauth_config(provider, app.values)
    body = {"client_id": app.client_id, "client_secret": app.client_secret, **form}
    try:
        async with http_client() as c:
            r = await c.post(cfg.token_url, data=body, headers={"Accept": "application/json"})
    except httpx.HTTPError as exc:
        raise OAuthFailure("Couldn't reach the sign-in service. Try again") from exc
    try:
        data: dict[str, Any] = r.json()
    except ValueError:
        data = {}
    if r.status_code >= 400:
        code = str(data.get("error") or r.status_code)
        reconnect = code in ("invalid_grant", "unauthorized_client", "interaction_required")
        raise OAuthFailure(f"Sign-in was refused ({code})", reconnect=reconnect)
    return data


async def exchange_code(provider: str, code: str, verifier: str, app: AppCredentials, redirect_uri: str) -> TokenSet:
    data = await _token_request(provider, app, {
        "grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri, "code_verifier": verifier,
    })
    tokens = _token_set(data)
    if not tokens.refresh_token:
        raise OAuthFailure("The provider did not grant offline access. Connect again and accept all permissions")
    return tokens


async def refresh(provider: str, refresh_token: str, app: AppCredentials) -> TokenSet:
    form = {"grant_type": "refresh_token", "refresh_token": refresh_token}
    if provider == ONEDRIVE:
        form["scope"] = " ".join(oauth_config(provider, app.values).scopes)
    return _token_set(await _token_request(provider, app, form), previous_refresh=refresh_token)


async def revoke(provider: str, refresh_token: str | None) -> None:
    """Best effort: providers without a revocation endpoint (Microsoft) are skipped."""
    cfg = oauth_config(provider)
    if not cfg.revoke_url or not refresh_token:
        return
    try:
        async with http_client() as c:
            await c.post(cfg.revoke_url, data={"token": refresh_token})
    except httpx.HTTPError:
        return


# --------------------------------------------------------------------------- identity / verify
async def _get_json(c: httpx.AsyncClient, url: str, token: str, what: str) -> dict[str, Any]:
    try:
        r = await c.get(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
    except httpx.HTTPError as exc:
        raise OAuthFailure(f"Couldn't reach {what}. Try again") from exc
    if r.status_code in (401, 403):
        raise OAuthFailure(f"{what} refused access ({r.status_code}). Connect again and accept all permissions",
                           reconnect=True)
    if r.status_code >= 400:
        raise OAuthFailure(f"{what} returned an error ({r.status_code})")
    data: dict[str, Any] = r.json()
    return data


async def verify(provider: str, access_token: str) -> Identity:
    async with http_client() as c:
        if provider == GMAIL:
            profile = await _get_json(c, "https://gmail.googleapis.com/gmail/v1/users/me/profile", access_token, "Gmail")
            email = profile.get("emailAddress")
            return Identity(email=email, name=email, settings={"messages_total": profile.get("messagesTotal")})
        if provider == ONEDRIVE:
            me = await _get_json(c, "https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName",
                                 access_token, "Microsoft Graph")
            drive = await _get_json(c, "https://graph.microsoft.com/v1.0/me/drive?$select=id,driveType,webUrl",
                                    access_token, "OneDrive")
            if not drive.get("id"):
                raise OAuthFailure("This Microsoft account has no OneDrive")
            return Identity(email=me.get("mail") or me.get("userPrincipalName"), name=me.get("displayName"),
                            settings={"drive_id": drive["id"], "drive_type": drive.get("driveType"),
                                      "drive_url": drive.get("webUrl")})
    raise KeyError(provider)
