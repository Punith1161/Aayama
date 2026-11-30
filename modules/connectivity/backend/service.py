"""Use cases: authorise -> provider call -> repository -> audit. Secrets never leave this module."""

from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import DomainError, ModuleContext, NotFound, ValidationFailed

from . import mail, oauth, repository
from .crypto import ENV_KEY, SealError, encryption_configured, seal, seal_text, unseal, unseal_text
from .providers import (
    HOSTINGER,
    PROVIDERS,
    AppCredentials,
    CredentialField,
    ProviderSpec,
    checked_redirect_uri,
    redirect_uri,
)
from .schemas import (
    AppCredentialsIn,
    AppCredentialsOut,
    AuthorizeIn,
    AuthorizeOut,
    CallbackIn,
    CallbackOut,
    ConnectionOut,
    CredentialFieldOut,
    CredentialsIn,
    CredentialValueOut,
    ProviderOut,
    ProviderSetupOut,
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


@dataclass(frozen=True)
class MailAccess:
    """What a mail-reading module needs to fetch messages. Contains a secret (token or password):
    server-side use only — never return it from a route, log it or store it elsewhere."""

    provider: str
    account_email: str | None
    access_token: str | None = field(default=None, repr=False)     # gmail
    imap_host: str | None = None                                     # hostinger_mail
    imap_port: int | None = None
    username: str | None = None
    password: str | None = field(default=None, repr=False)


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


# --------------------------------------------------------------------------- app credentials (resolution)
NO_KEY_MESSAGE = (f"No encryption key is available on the server. Set {ENV_KEY} "
                  "(or JOIN_CODE_PEPPER / SUPABASE_SERVICE_ROLE_KEY) and restart the API")
RECONNECT_MESSAGE = "The app credentials changed. Connect again to use the new app"


def _app_seal_label(provider: str) -> str:
    return f"app:{provider}"       # binds the sealed values to this workspace + provider's app row


@dataclass(frozen=True)
class _AppState:
    creds: AppCredentials | None
    row: dict[str, Any] | None
    error: str | None = None


def _from_row(workspace_id: uuid.UUID, spec: ProviderSpec, row: dict[str, Any]) -> _AppState:
    config = row.get("config") or {}
    values = {f.key: str(config.get(f.key) or "").strip() for f in spec.app_fields if not f.secret}
    if row.get("secret"):
        try:
            sealed = unseal(workspace_id, _app_seal_label(spec.key), row["secret"])
        except SealError:
            return _AppState(None, row, "The stored client secret can't be decrypted (the server key changed). "
                                        "Enter it again")
        values.update({f.key: str(sealed.get(f.key) or "") for f in spec.app_fields if f.secret})
    for f in spec.app_fields:
        values[f.key] = values.get(f.key) or f.default
    missing = [f.label for f in spec.app_fields if f.required and not values.get(f.key)]
    if missing:
        return _AppState(None, row, f"Missing {', '.join(missing)}")
    return _AppState(AppCredentials(provider=spec.key, values=values, source="workspace"), row)


def _from_env(spec: ProviderSpec) -> AppCredentials | None:
    values = spec.env_values()
    if any(f.required and not values.get(f.key) for f in spec.app_fields):
        return None
    return AppCredentials(provider=spec.key, values=values, source="env")


def _resolve(workspace_id: uuid.UUID, spec: ProviderSpec, row: dict[str, Any] | None) -> _AppState:
    """Workspace-stored app credentials first, then the env-var fallback. A stored row is never mixed
    with env values (a broken row is reported, not silently replaced by another app)."""
    if not spec.app_fields:
        return _AppState(None, None)
    if row is not None:
        return _from_row(workspace_id, spec, row)
    return _AppState(_from_env(spec), None)


async def resolve_app_credentials(conn: AsyncConnection, workspace_id: uuid.UUID,
                                  provider: str) -> AppCredentials | None:
    """The OAuth app registration to use for this workspace (workspace row -> env vars), or None."""
    spec = spec_of(provider)
    if not spec.app_fields:
        return None
    return _resolve(workspace_id, spec, await repository.get_app_credentials(conn, workspace_id, provider)).creds


def _is_configured(spec: ProviderSpec, app: _AppState) -> bool:
    return encryption_configured() and (spec.auth != "oauth" or app.creds is not None)


def _display(f: CredentialField, value: str) -> str | None:
    if f.secret or not value:
        return None
    if f.display == "full":
        return value
    return "…" + value[-4:] if len(value) > 4 else "…"


def _app_out(spec: ProviderSpec, app: _AppState) -> AppCredentialsOut:
    if app.creds is not None:
        values = app.creds.values
        source = app.creds.source
    elif app.row is not None:          # stored but unusable: show what is known, never a secret
        config = app.row.get("config") or {}
        values = {f.key: str(config.get(f.key) or "") for f in spec.app_fields if not f.secret}
        values.update({f.key: "x" for f in spec.app_fields if f.secret and app.row.get("secret")})
        source = "workspace"
    else:
        values, source = {}, None
    fields = []
    for f in spec.app_fields:
        v = values.get(f.key) or ""
        fields.append(CredentialValueOut(key=f.key, set=bool(v), value=_display(f, v)))
    row = app.row or {}
    return AppCredentialsOut(source=source, fields=fields, stored=app.row is not None, error=app.error,
                             updated_at=row.get("updated_at"), updated_by_name=row.get("updated_by_name"))


def _setup_out(spec: ProviderSpec) -> ProviderSetupOut | None:
    if not spec.app_fields:
        return None
    return ProviderSetupOut(
        fields=[CredentialFieldOut(key=f.key, label=f.label, secret=f.secret, required=f.required, help=f.help,
                                   placeholder=f.placeholder, env=f.env) for f in spec.app_fields],
        steps=list(spec.setup_steps), url=spec.setup_url)


def _provider_out(spec: ProviderSpec, row: dict[str, Any] | None, app: _AppState, can_manage: bool) -> ProviderOut:
    configured = _is_configured(spec, app)
    missing = spec.missing_env() if can_manage and not configured and app.row is None else []
    if not encryption_configured() and ENV_KEY not in missing and can_manage:
        missing.insert(0, ENV_KEY)
    return ProviderOut(key=spec.key, name=spec.name, description=spec.description, icon=spec.icon, auth=spec.auth,
                       capabilities=list(spec.capabilities), configured=configured, missing_env=missing,
                       connection=_connection_out(row) if row else None, encryption_ready=encryption_configured(),
                       setup=_setup_out(spec),
                       app_credentials=_app_out(spec, app) if can_manage and spec.app_fields else None)


async def _providers(ctx: ModuleContext, can_manage: bool, only: str | None = None) -> list[ProviderOut]:
    rows = {r["provider"]: r for r in await repository.list_connections(ctx.conn, ctx.workspace.id)}
    apps = {r["provider"]: r for r in await repository.list_app_credentials(ctx.conn, ctx.workspace.id)}
    return [_provider_out(spec, rows.get(key), _resolve(ctx.workspace.id, spec, apps.get(key)), can_manage)
            for key, spec in PROVIDERS.items() if only is None or key == only]


async def list_providers(ctx: ModuleContext) -> list[ProviderOut]:
    await ctx.ensure("connectivity.read")
    return await _providers(ctx, await ctx.can("connectivity.manage"))


async def _provider(ctx: ModuleContext, provider: str) -> ProviderOut:
    return (await _providers(ctx, True, provider))[0]


async def _require_configured(conn: AsyncConnection, workspace_id: uuid.UUID,
                              spec: ProviderSpec) -> AppCredentials | None:
    """Raises 409 provider-not-configured unless the provider can be used; returns its app credentials."""
    if not encryption_configured():
        raise NotConfigured(NO_KEY_MESSAGE, missing_env=[ENV_KEY])
    if spec.auth != "oauth":
        return None
    app = _resolve(workspace_id, spec, await repository.get_app_credentials(conn, workspace_id, spec.key))
    if app.creds is None:
        reason = f" ({app.error})" if app.error else ""
        raise NotConfigured(f"{spec.name} isn't set up yet{reason}. A workspace manager can add the app "
                            "credentials in Settings → Connectivity", missing_env=spec.missing_env())
    return app.creds


async def _require_app(conn: AsyncConnection, workspace_id: uuid.UUID, spec: ProviderSpec) -> AppCredentials:
    app = await _require_configured(conn, workspace_id, spec)
    if app is None:
        raise ValidationFailed(f"{spec.name} connects with credentials, not sign-in")
    return app


# --------------------------------------------------------------------------- app credentials (CRUD)
async def save_app_credentials(ctx: ModuleContext, provider: str, body: AppCredentialsIn) -> ProviderOut:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    if not spec.app_fields:
        raise ValidationFailed(f"{spec.name} doesn't use app credentials")
    if not encryption_configured():
        raise NotConfigured(NO_KEY_MESSAGE, missing_env=[ENV_KEY])
    known = {f.key for f in spec.app_fields}
    unknown = sorted(set(body.values) - known)
    if unknown:
        raise ValidationFailed(f"Unknown field(s): {', '.join(unknown)}")

    row = await repository.get_app_credentials(ctx.conn, ctx.workspace.id, provider)
    before = _client_id_of(spec, row)
    stored_secrets: dict[str, Any] = {}
    if row and row.get("secret"):
        try:
            stored_secrets = unseal(ctx.workspace.id, _app_seal_label(provider), row["secret"])
        except SealError:
            stored_secrets = {}
    config: dict[str, str] = {}
    secrets: dict[str, str] = {}
    for f in spec.app_fields:
        value = (body.values.get(f.key) or "").strip()
        if f.secret and not value:
            value = str(stored_secrets.get(f.key) or "")        # empty secret = keep the stored one
        if value and not re.fullmatch(f.pattern, value):
            raise ValidationFailed(f"{f.label} doesn't look right. Check for spaces or a missing part")
        if f.required and not value:
            raise ValidationFailed(f"{f.label} is required")
        if value:
            (secrets if f.secret else config)[f.key] = value
    sealed = seal(ctx.workspace.id, _app_seal_label(provider), secrets) if secrets else None
    await repository.upsert_app_credentials(ctx.conn, workspace_id=ctx.workspace.id, provider=provider,
                                            config=config, secret=sealed, updated_by=ctx.actor.id)
    reconnect = await _maybe_needs_reconnect(ctx, provider, before, config.get("client_id") or None)
    await ctx.audit("connectivity.app_credentials_saved", "app_credentials", None,
                    {"provider": provider, "client_id_changed": reconnect})
    return await _provider(ctx, provider)


async def delete_app_credentials(ctx: ModuleContext, provider: str) -> None:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    row = await repository.get_app_credentials(ctx.conn, ctx.workspace.id, provider)
    if row is None:
        raise NotFound(f"{spec.name} has no app credentials stored in this workspace")
    before = _client_id_of(spec, row)
    await repository.delete_app_credentials(ctx.conn, ctx.workspace.id, provider)
    after = _client_id_of(spec, None)                           # env fallback, if any
    reconnect = await _maybe_needs_reconnect(ctx, provider, before, after)
    await ctx.audit("connectivity.app_credentials_removed", "app_credentials", None,
                    {"provider": provider, "client_id_changed": reconnect})


def _client_id_of(spec: ProviderSpec, row: dict[str, Any] | None) -> str | None:
    """The client id the connection's tokens belong to: the stored row's (even when the row is otherwise
    unusable, e.g. its secret can't be decrypted any more), else the env app's."""
    if row is not None:
        return str((row.get("config") or {}).get("client_id") or "").strip() or None
    env = _from_env(spec)
    return env.client_id or None if env else None


async def _maybe_needs_reconnect(ctx: ModuleContext, provider: str, old: str | None, new: str | None) -> bool:
    """Tokens are bound to the OAuth client: only a different client id invalidates the connection."""
    if old == new:
        return False
    await repository.mark_needs_reconnect(ctx.conn, ctx.workspace.id, provider, RECONNECT_MESSAGE)
    return True


# --------------------------------------------------------------------------- OAuth
async def authorize(ctx: ModuleContext, provider: str, body: AuthorizeIn | None = None) -> AuthorizeOut:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    if spec.auth != "oauth":
        raise ValidationFailed(f"{spec.name} connects with credentials, not sign-in")
    app = await _require_app(ctx.conn, ctx.workspace.id, spec)
    redirect = checked_redirect_uri(body.redirect_uri if body else None)
    if redirect is None:
        raise ValidationFailed("Sign-in can't return to this web address. The server only allows the addresses in "
                               "APP_BASE_URL and CORS_ORIGINS")
    # The workspace id prefix lets the callback page route the code back to this workspace;
    # the random part is what makes the state unguessable. Only its hash is stored.
    state = f"{ctx.workspace.id}.{oauth.new_state()}"
    verifier = oauth.new_verifier()
    await repository.insert_state(ctx.conn, workspace_id=ctx.workspace.id, user_id=ctx.actor.id, provider=provider,
                                  state_hash=oauth.hash_state(state), code_verifier=seal_text(verifier),
                                  ttl_minutes=STATE_TTL_MINUTES, redirect_uri=redirect)
    return AuthorizeOut(authorization_url=oauth.authorization_url(provider, state, verifier, app, redirect),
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
    try:
        app = await _require_app(ctx.conn, ctx.workspace.id, spec)
    except NotConfigured as exc:
        return out(False, exc.detail)
    try:
        verifier = unseal_text(row["code_verifier"])
        tokens = await oauth.exchange_code(spec.key, body.code, verifier, app, row["redirect_uri"] or redirect_uri())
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
    app = await resolve_app_credentials(conn, workspace_id, provider)
    if app is None:
        raise ConnectionUnavailable(f"{spec.name} isn't set up in this workspace any more. A manager can add the "
                                    "app credentials in Settings → Connectivity")
    try:
        tokens = await oauth.refresh(provider, str(refresh_token), app)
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
    await _ensure_usable(conn, workspace_id, spec)
    _, token = await _fresh_tokens(conn, workspace_id, provider, force_refresh)
    return token


async def _ensure_usable(conn: AsyncConnection, workspace_id: uuid.UUID, spec: ProviderSpec) -> None:
    try:
        await _require_configured(conn, workspace_id, spec)
    except NotConfigured as exc:
        raise ConnectionUnavailable(exc.detail) from exc


async def connection_info(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> ConnectionInfo | None:
    row = await repository.get_connection(conn, workspace_id, provider)
    if row is None:
        return None
    return ConnectionInfo(provider=provider, status=row["status"], account_email=row["account_email"],
                          account_name=row["account_name"], settings=dict(row["settings"] or {}))


async def mail_access(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> MailAccess:
    spec = spec_of(provider)
    if "mail.read" not in spec.capabilities:
        raise ValidationFailed(f"{spec.name} does not provide mail")
    if spec.auth == "oauth":
        await _ensure_usable(conn, workspace_id, spec)
        token_row, token = await _fresh_tokens(conn, workspace_id, provider, False)
        return MailAccess(provider=provider, account_email=token_row["account_email"], access_token=token)
    row = await repository.get_connection(conn, workspace_id, provider)
    if row is None:
        raise ConnectionUnavailable(f"{spec.name} is not connected. A manager can connect it in "
                                    "Settings → Connectivity")
    if not encryption_configured():
        raise ConnectionUnavailable(f"{spec.name} is not configured on the server")
    try:
        password = str(unseal(workspace_id, provider, row["secret"])["password"])
    except (SealError, KeyError) as exc:
        raise ConnectionUnavailable(f"{spec.name} needs to be connected again") from exc
    s = row["settings"] or {}
    return MailAccess(provider=provider, account_email=row["account_email"],
                      imap_host=str(s.get("imap_host") or mail.DEFAULT_IMAP_HOST),
                      imap_port=int(s.get("imap_port") or mail.DEFAULT_IMAP_PORT),
                      username=row["account_email"], password=password)


# --------------------------------------------------------------------------- credentials (Hostinger)
async def save_credentials(ctx: ModuleContext, provider: str, body: CredentialsIn) -> ProviderOut:
    await ctx.ensure("connectivity.manage")
    spec = spec_of(provider)
    if spec.auth != "credentials":
        raise ValidationFailed(f"{spec.name} connects with sign-in, not a password")
    await _require_configured(ctx.conn, ctx.workspace.id, spec)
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
    await _require_configured(ctx.conn, ctx.workspace.id, spec)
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
