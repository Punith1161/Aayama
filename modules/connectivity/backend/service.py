"""Use cases: authorise -> provider call -> repository -> audit. Secrets never leave this module."""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import DomainError, ModuleContext, NotFound, ValidationFailed

from . import mail, oauth, repository
from .crypto import SealError, seal, seal_text, unseal, unseal_text
from .providers import HOSTINGER, PROVIDERS, ProviderSpec
from .schemas import (
    AuthorizeOut,
    CallbackIn,
    CallbackOut,
    ConnectionOut,
    CredentialsIn,
    ProviderOut,
    TestOut,
)

log = logging.getLogger(__name__)

STATE_TTL_MINUTES = 10
REFRESH_SKEW = timedelta(seconds=90)


class NotConfigured(DomainError):
    status, code, title = 409, "provider-not-configured", "This integration is not configured on the server"


class ConnectionUnavailable(DomainError):
    status, code, title = 409, "connection-unavailable", "The connected account is not available"


@dataclass(frozen=True)
class ConnectionInfo:
    """What other modules may know about a connection (no secrets)."""

    provider: str
    status: str
    account_email: str | None
    account_name: str | None
    settings: dict[str, Any] = field(default_factory=dict)


def spec_of(provider: str) -> ProviderSpec:
    spec = PROVIDERS.get(provider)
    if spec is None:
        raise NotFound("Unknown integration")
    return spec


# --------------------------------------------------------------------------- views
_PUBLIC_DETAILS = ("imap_host", "imap_port", "smtp_host", "smtp_port", "drive_type", "drive_url")


def _connection_out(row: dict[str, Any]) -> ConnectionOut:
    settings = row.get("settings") or {}
    return ConnectionOut(
        status=row["status"], account_email=row["account_email"], account_name=row["account_name"],
        scopes=list(row["scopes"] or []), last_verified_at=row["last_verified_at"], last_error=row["last_error"],
        connected_by=row["connected_by"], connected_by_name=row.get("connected_by_name") or None,
        connected_at=row["created_at"],
        details={k: settings[k] for k in _PUBLIC_DETAILS if settings.get(k) is not None},
    )


def _provider_out(spec: ProviderSpec, row: dict[str, Any] | None, can_manage: bool) -> ProviderOut:
    missing = spec.missing_env()
    return ProviderOut(key=spec.key, name=spec.name, description=spec.description, icon=spec.icon, auth=spec.auth,
                       capabilities=list(spec.capabilities), configured=not missing,
                       missing_env=missing if can_manage else [],
                       connection=_connection_out(row) if row else None)


async def list_providers(ctx: ModuleContext) -> list[ProviderOut]:
    await ctx.ensure("connectivity.read")
    can_manage = await ctx.can("connectivity.manage")
    rows = {r["provider"]: r for r in await repository.list_connections(ctx.conn, ctx.workspace.id)}
    return [_provider_out(spec, rows.get(key), can_manage) for key, spec in PROVIDERS.items()]


async def _provider(ctx: ModuleContext, provider: str) -> ProviderOut:
    rows = {r["provider"]: r for r in await repository.list_connections(ctx.conn, ctx.workspace.id)}
    return _provider_out(spec_of(provider), rows.get(provider), True)


def _require_configured(spec: ProviderSpec) -> None:
    missing = spec.missing_env()
    if missing:
        raise NotConfigured(f"{spec.name} is not configured on the server. Set {', '.join(missing)}",
                            missing_env=missing)


# --------------------------------------------------------------------------- OAuth
async def authorize(ctx: ModuleContext, provider: str) -> AuthorizeOut:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    if spec.auth != "oauth":
        raise ValidationFailed(f"{spec.name} connects with credentials, not sign-in")
    _require_configured(spec)
    # The workspace id prefix lets the callback page route the code back to this workspace;
    # the random part is what makes the state unguessable. Only its hash is stored.
    state = f"{ctx.workspace.id}.{oauth.new_state()}"
    verifier = oauth.new_verifier()
    await repository.insert_state(ctx.conn, workspace_id=ctx.workspace.id, user_id=ctx.actor.id, provider=provider,
                                  state_hash=oauth.hash_state(state), code_verifier=seal_text(verifier),
                                  ttl_minutes=STATE_TTL_MINUTES)
    return AuthorizeOut(authorization_url=oauth.authorization_url(provider, state, verifier),
                        expires_in=STATE_TTL_MINUTES * 60)


async def callback(ctx: ModuleContext, body: CallbackIn) -> CallbackOut:
    await ctx.ensure("connectivity.manage")
    prefix = body.state.split(".", 1)[0]
    if prefix != str(ctx.workspace.id):
        raise ValidationFailed("This sign-in response belongs to another workspace")
    row = await repository.take_state(ctx.conn, oauth.hash_state(body.state))
    if row is None or row["user_id"] != ctx.actor.id or row["workspace_id"] != ctx.workspace.id:
        raise ValidationFailed("This sign-in link is invalid or was already used. Start again from Settings")
    spec = spec_of(row["provider"])

    def out(connected: bool, message: str) -> CallbackOut:
        return CallbackOut(provider=spec.key, provider_name=spec.name, workspace_slug=ctx.workspace.slug,
                           connected=connected, message=message)

    if not row["fresh"]:
        return out(False, "The sign-in took too long and expired. Try again")
    if body.error:
        msg = "Sign-in was cancelled" if body.error == "access_denied" else f"Sign-in failed ({body.error})"
        return out(False, msg)
    if not body.code:
        return out(False, "The provider did not return an authorization code")
    _require_configured(spec)
    try:
        verifier = unseal_text(row["code_verifier"])
        tokens = await oauth.exchange_code(spec.key, body.code, verifier)
        identity = await oauth.verify(spec.key, tokens.access_token)
    except SealError:
        return out(False, "The sign-in could not be completed. Try again")
    except oauth.OAuthFailure as exc:
        log.info("connectivity: oauth callback failed", extra={"provider": spec.key, "error": str(exc)})
        return out(False, str(exc))
    secret = seal(ctx.workspace.id, spec.key, {"access_token": tokens.access_token,
                                               "refresh_token": tokens.refresh_token})
    await repository.upsert_connection(
        ctx.conn, workspace_id=ctx.workspace.id, provider=spec.key, secret=secret, account_email=identity.email,
        account_name=identity.name, scopes=tokens.scopes, settings=identity.settings,
        token_expires_at=tokens.expires_at, connected_by=ctx.actor.id)
    await ctx.audit("connectivity.connected", "connection", None, {"provider": spec.key, "account": identity.email})
    return out(True, f"{spec.name} connected as {identity.email or identity.name or 'your account'}")


async def _fresh_tokens(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str,
                        force_refresh: bool) -> tuple[dict[str, Any], str]:
    row = await repository.get_connection(conn, workspace_id, provider)
    spec = spec_of(provider)
    if row is None:
        raise ConnectionUnavailable(f"{spec.name} is not connected. A manager can connect it in "
                                    "Settings → Connectivity")
    expires = row["token_expires_at"]
    if not force_refresh and expires is not None and expires - REFRESH_SKEW > datetime.now(UTC):
        try:
            return row, str(unseal(workspace_id, provider, row["secret"])["access_token"])
        except (SealError, KeyError) as exc:
            raise ConnectionUnavailable(f"{spec.name} needs to be connected again") from exc
    # Refresh under a row lock so concurrent requests don't race each other.
    row = await repository.get_connection(conn, workspace_id, provider, for_update=True)
    if row is None:
        raise ConnectionUnavailable(f"{spec.name} is not connected")
    try:
        secret = unseal(workspace_id, provider, row["secret"])
    except SealError as exc:
        raise ConnectionUnavailable(f"{spec.name} needs to be connected again") from exc
    if not force_refresh and row["token_expires_at"] and row["token_expires_at"] - REFRESH_SKEW > datetime.now(UTC):
        return row, str(secret["access_token"])
    refresh_token = secret.get("refresh_token")
    if not refresh_token:
        raise ConnectionUnavailable(f"{spec.name} needs to be connected again")
    try:
        tokens = await oauth.refresh(provider, str(refresh_token))
    except oauth.OAuthFailure as exc:
        raise ConnectionUnavailable(f"{spec.name}: {exc}. A manager may need to connect it again") from exc
    await repository.update_tokens(conn, row["id"], secret=seal(workspace_id, provider, {
        "access_token": tokens.access_token, "refresh_token": tokens.refresh_token}),
        token_expires_at=tokens.expires_at, scopes=tokens.scopes or None)
    return row, tokens.access_token


async def access_token(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str, *,
                       force_refresh: bool = False) -> str:
    spec = spec_of(provider)
    if spec.auth != "oauth":
        raise ValidationFailed(f"{spec.name} does not use access tokens")
    if not spec.configured():
        raise ConnectionUnavailable(f"{spec.name} is not configured on the server")
    _, token = await _fresh_tokens(conn, workspace_id, provider, force_refresh)
    return token


async def connection_info(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> ConnectionInfo | None:
    row = await repository.get_connection(conn, workspace_id, provider)
    if row is None:
        return None
    return ConnectionInfo(provider=provider, status=row["status"], account_email=row["account_email"],
                          account_name=row["account_name"], settings=dict(row["settings"] or {}))


# --------------------------------------------------------------------------- credentials (Hostinger)
async def save_credentials(ctx: ModuleContext, provider: str, body: CredentialsIn) -> ProviderOut:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    if spec.auth != "credentials":
        raise ValidationFailed(f"{spec.name} connects with sign-in, not a password")
    _require_configured(spec)
    try:
        srv = mail.servers(body.imap_host, body.imap_port, body.smtp_host, body.smtp_port)
        await mail.verify_imap(str(body.email), body.password, srv)
    except mail.MailCheckFailed as exc:
        raise ValidationFailed(str(exc)) from exc
    secret = seal(ctx.workspace.id, provider, {"password": body.password})
    await repository.upsert_connection(
        ctx.conn, workspace_id=ctx.workspace.id, provider=provider, secret=secret, account_email=str(body.email),
        account_name=str(body.email), scopes=[], settings=srv.as_settings(), token_expires_at=None,
        connected_by=ctx.actor.id)
    await ctx.audit("connectivity.connected", "connection", None, {"provider": provider, "account": str(body.email)})
    return await _provider(ctx, provider)


# --------------------------------------------------------------------------- test / disconnect
async def test(ctx: ModuleContext, provider: str) -> TestOut:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    _require_configured(spec)
    row = await repository.get_connection(ctx.conn, ctx.workspace.id, provider)
    if row is None:
        raise NotFound(f"{spec.name} is not connected")
    try:
        if spec.auth == "oauth":
            token = await access_token(ctx.conn, ctx.workspace.id, provider)
            identity = await oauth.verify(provider, token)
            await repository.mark_verified(ctx.conn, row["id"], account_email=identity.email,
                                           account_name=identity.name, settings=identity.settings)
        elif provider == HOSTINGER:
            secret = unseal(ctx.workspace.id, provider, row["secret"])
            s = row["settings"] or {}
            srv = mail.MailServers(s.get("imap_host", mail.DEFAULT_IMAP_HOST),
                                   int(s.get("imap_port", mail.DEFAULT_IMAP_PORT)),
                                   s.get("smtp_host", mail.DEFAULT_SMTP_HOST),
                                   int(s.get("smtp_port", mail.DEFAULT_SMTP_PORT)))
            await mail.verify_imap(row["account_email"] or "", str(secret["password"]), srv)
            await repository.mark_verified(ctx.conn, row["id"], account_email=None, account_name=None, settings=None)
        ok, message = True, f"{spec.name} is working"
    except SealError:
        ok, message = False, "The stored credentials can't be read (the encryption key changed). Connect again"
    except (oauth.OAuthFailure, mail.MailCheckFailed, DomainError) as exc:
        ok, message = False, str(exc)
    if not ok:
        await repository.mark_error(ctx.conn, row["id"], message)
    return TestOut(ok=ok, message=message, provider=await _provider(ctx, provider))


async def disconnect(ctx: ModuleContext, provider: str) -> None:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    row = await repository.get_connection(ctx.conn, ctx.workspace.id, provider, for_update=True)
    if row is None:
        raise NotFound(f"{spec.name} is not connected")
    if spec.auth == "oauth":
        try:
            secret = unseal(ctx.workspace.id, provider, row["secret"])
            await oauth.revoke(provider, secret.get("refresh_token"))
        except SealError:
            pass                       # nothing usable to revoke; deleting the row is enough
    await repository.delete_connection(ctx.conn, ctx.workspace.id, provider)
    await ctx.audit("connectivity.disconnected", "connection", None,
                    {"provider": provider, "account": row["account_email"]})


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
