"""Provider registry. Adding an integration = adding a ProviderSpec here (plus, for OAuth providers,
an OAuthConfig and a `verify` implementation in oauth.py, or a credentials verifier in mail.py).

OAuth providers declare the *app credentials* they need (`app_fields`). Workspace managers enter them in
Settings -> Connectivity (stored per workspace, secrets encrypted); the matching env vars are only an
optional fallback for existing deployments.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import urlsplit

from aayama_api.sdk import Settings, get_settings

from .crypto import ENV_KEY, encryption_configured

AuthKind = Literal["oauth", "credentials"]
CALLBACK_PATH = "/connect/callback"


@dataclass(frozen=True)
class OAuthConfig:
    authorize_url: str
    token_url: str
    scopes: tuple[str, ...]
    extra_authorize_params: dict[str, str] = field(default_factory=dict)
    revoke_url: str | None = None


@dataclass(frozen=True)
class CredentialField:
    """One value of a provider's OAuth app registration (e.g. client id / secret / tenant)."""

    key: str
    label: str
    env: str                               # optional env-var fallback (settings attribute = env.lower())
    secret: bool = False                   # encrypted at rest, never returned by the API
    required: bool = True
    help: str = ""
    placeholder: str = ""
    pattern: str = r"^\S{1,1000}$"         # server-side validation (tenant ends up in a URL path)
    display: Literal["full", "last4"] = "last4"   # how a non-secret value is echoed back to managers
    default: str = ""


@dataclass(frozen=True)
class ProviderSpec:
    key: str
    name: str
    description: str
    icon: str                            # lucide icon name hint for the UI
    auth: AuthKind
    capabilities: tuple[str, ...]        # what other modules can use it for (e.g. "files", "mail.read")
    app_fields: tuple[CredentialField, ...] = ()
    setup_steps: tuple[str, ...] = ()    # how to create the OAuth app; "{redirect_uri}" is filled in by the UI
    setup_url: str | None = None

    @property
    def required_env(self) -> tuple[str, ...]:
        return tuple(f.env for f in self.app_fields if f.required)

    def env_values(self, s: Settings | None = None) -> dict[str, str]:
        s = s or get_settings()
        out = {}
        for f in self.app_fields:
            value = str(getattr(s, f.env.lower(), "") or "").strip()
            out[f.key] = value or f.default
        return out

    def missing_env(self, s: Settings | None = None) -> list[str]:
        """Env-var fallback only. The workspace-stored credentials are resolved in the service."""
        s = s or get_settings()
        missing = [f.env for f in self.app_fields
                   if f.required and not str(getattr(s, f.env.lower(), "") or "").strip()]
        if not encryption_configured():
            missing.insert(0, ENV_KEY)
        return missing

    def configured(self, s: Settings | None = None) -> bool:
        """True when the env-var fallback alone is complete (see service.resolve_app_credentials)."""
        return not self.missing_env(s)


@dataclass(frozen=True)
class AppCredentials:
    """A provider's resolved OAuth app registration. SECRET (client secret) — server-side only."""

    provider: str
    values: dict[str, str] = field(repr=False)
    source: Literal["workspace", "env"]

    @property
    def client_id(self) -> str:
        return self.values.get("client_id", "")

    @property
    def client_secret(self) -> str:
        return self.values.get("client_secret", "")


GMAIL = "gmail"
HOSTINGER = "hostinger_mail"
ONEDRIVE = "onedrive"

_CLIENT_ID = r"^[A-Za-z0-9._-]{4,300}$"

PROVIDERS: dict[str, ProviderSpec] = {
    GMAIL: ProviderSpec(
        key=GMAIL, name="Gmail", icon="mail", auth="oauth",
        description="Read mail from a Google account with Google sign-in (read-only access).",
        capabilities=("mail.read",),
        app_fields=(
            CredentialField("client_id", "Client ID", "GOOGLE_CLIENT_ID", pattern=_CLIENT_ID,
                            placeholder="1234567890-abc.apps.googleusercontent.com",
                            help="Google Cloud console → APIs & Services → Credentials → your OAuth client."),
            CredentialField("client_secret", "Client secret", "GOOGLE_CLIENT_SECRET", secret=True,
                            placeholder="GOCSPX-…", help="Shown when you create the OAuth client."),
        ),
        setup_url="https://console.cloud.google.com/apis/credentials",
        setup_steps=(
            "Open the Google Cloud console and pick (or create) a project.",
            "APIs & Services → Library: enable the Gmail API.",
            "APIs & Services → OAuth consent screen: configure it and add the scopes openid, email and "
            "https://www.googleapis.com/auth/gmail.readonly. While the app is in Testing, add your account as a "
            "test user.",
            "APIs & Services → Credentials → Create credentials → OAuth client ID, type “Web application”.",
            "Under Authorized redirect URIs add {redirect_uri}",
            "Copy the client ID and client secret into the form below, save, then Connect.",
        ),
    ),
    HOSTINGER: ProviderSpec(
        key=HOSTINGER, name="Hostinger Mail", icon="inbox", auth="credentials",
        description="Connect a Hostinger mailbox over IMAP and SMTP with its email address and password.",
        capabilities=("mail.read", "mail.send"),
    ),
    ONEDRIVE: ProviderSpec(
        key=ONEDRIVE, name="Microsoft OneDrive", icon="cloud", auth="oauth",
        description="Store project documents in OneDrive. Each project gets its own folder under /Aayama.",
        capabilities=("files",),
        app_fields=(
            CredentialField("client_id", "Application (client) ID", "MS_CLIENT_ID", pattern=_CLIENT_ID,
                            placeholder="00000000-0000-0000-0000-000000000000",
                            help="Microsoft Entra admin center → App registrations → your app → Overview."),
            CredentialField("client_secret", "Client secret value", "MS_CLIENT_SECRET", secret=True,
                            help="Certificates & secrets → New client secret. Copy the Value, not the Secret ID."),
            CredentialField("tenant", "Tenant", "MS_TENANT", required=False, display="full", default="",
                            pattern=r"^[A-Za-z0-9.-]{1,100}$", placeholder="common",
                            help="“common” (work and personal accounts), “organizations”, “consumers” or your "
                                 "directory (tenant) ID. Leave empty for “common”."),
        ),
        setup_url="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
        setup_steps=(
            "Open the Microsoft Entra admin center → App registrations → New registration.",
            "Choose who can sign in (any organizational directory and personal Microsoft accounts works with "
            "the “common” tenant).",
            "Redirect URI: platform “Web”, value {redirect_uri}",
            "API permissions → Add a permission → Microsoft Graph → Delegated: offline_access, User.Read and "
            "Files.ReadWrite.",
            "Certificates & secrets → New client secret; copy its Value.",
            "Copy the Application (client) ID and the secret value into the form below, save, then Connect.",
        ),
    ),
}


def ms_tenant(values: dict[str, str] | None = None) -> str:
    tenant = ((values or {}).get("tenant") or "").strip()
    if not tenant and values is None:
        tenant = (get_settings().ms_tenant or "").strip()
    return tenant or "common"


def oauth_config(provider: str, values: dict[str, str] | None = None) -> OAuthConfig:
    if provider == GMAIL:
        return OAuthConfig(
            authorize_url="https://accounts.google.com/o/oauth2/v2/auth",
            token_url="https://oauth2.googleapis.com/token",  # noqa: S106 - endpoint URL, not a secret
            scopes=("openid", "email", "https://www.googleapis.com/auth/gmail.readonly"),
            # offline + consent so Google returns a refresh token every time the user connects
            extra_authorize_params={"access_type": "offline", "prompt": "consent", "include_granted_scopes": "true"},
            revoke_url="https://oauth2.googleapis.com/revoke",
        )
    if provider == ONEDRIVE:
        base = f"https://login.microsoftonline.com/{ms_tenant(values)}/oauth2/v2.0"
        return OAuthConfig(
            authorize_url=f"{base}/authorize", token_url=f"{base}/token",
            scopes=("offline_access", "User.Read", "Files.ReadWrite"),
            extra_authorize_params={"prompt": "select_account", "response_mode": "query"},
        )
    raise KeyError(provider)


# --------------------------------------------------------------------------- redirect URI
def _origin(url: str) -> str | None:
    """Normalised scheme://host[:port] of an http(s) URL, or None."""
    try:
        parts = urlsplit(url.strip())
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        return None
    default = 443 if parts.scheme == "https" else 80
    host = parts.hostname.lower()
    if ":" in host:
        host = f"[{host}]"
    return f"{parts.scheme}://{host}" + (f":{port}" if port and port != default else "")


def allowed_origins(s: Settings | None = None) -> set[str]:
    s = s or get_settings()
    out = {o for o in (_origin(x) for x in [s.app_base_url, *s.cors_origins] if x and x != "*") if o}
    return out


def redirect_uri() -> str:
    """The default redirect URI ({APP_BASE_URL}/connect/callback)."""
    return get_settings().app_base_url.rstrip("/") + CALLBACK_PATH


def checked_redirect_uri(candidate: str | None) -> str | None:
    """`candidate` normalised when it is <allowed origin>/connect/callback, else None.
    No candidate -> the APP_BASE_URL default."""
    if not candidate:
        return redirect_uri()
    try:
        parts = urlsplit(candidate.strip())
    except ValueError:
        return None
    origin = _origin(candidate)
    if (origin is None or parts.path != CALLBACK_PATH or parts.query or parts.fragment
            or origin not in allowed_origins()):
        return None
    return origin + CALLBACK_PATH
