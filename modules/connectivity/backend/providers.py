"""Provider registry. Adding an integration = adding a ProviderSpec here (plus, for OAuth providers,
an OAuthConfig and a `verify` implementation in oauth.py, or a credentials verifier in mail.py)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from aayama_api.sdk import Settings, get_settings

from .crypto import ENV_KEY, encryption_configured

AuthKind = Literal["oauth", "credentials"]


@dataclass(frozen=True)
class OAuthConfig:
    authorize_url: str
    token_url: str
    scopes: tuple[str, ...]
    extra_authorize_params: dict[str, str] = field(default_factory=dict)
    revoke_url: str | None = None


@dataclass(frozen=True)
class ProviderSpec:
    key: str
    name: str
    description: str
    icon: str                            # lucide icon name hint for the UI
    auth: AuthKind
    required_env: tuple[str, ...]        # settings that must be non-empty, as env var names
    capabilities: tuple[str, ...]        # what other modules can use it for (e.g. "files", "mail.read")

    def missing_env(self, s: Settings | None = None) -> list[str]:
        s = s or get_settings()
        missing = [name for name in self.required_env if not str(getattr(s, name.lower(), "") or "").strip()]
        if not encryption_configured():
            missing.insert(0, ENV_KEY)
        return missing

    def configured(self, s: Settings | None = None) -> bool:
        return not self.missing_env(s)


GMAIL = "gmail"
HOSTINGER = "hostinger_mail"
ONEDRIVE = "onedrive"

PROVIDERS: dict[str, ProviderSpec] = {
    GMAIL: ProviderSpec(
        key=GMAIL, name="Gmail", icon="mail", auth="oauth",
        description="Read mail from a Google account with Google sign-in (read-only access).",
        required_env=("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"), capabilities=("mail.read",),
    ),
    HOSTINGER: ProviderSpec(
        key=HOSTINGER, name="Hostinger Mail", icon="inbox", auth="credentials",
        description="Connect a Hostinger mailbox over IMAP and SMTP with its email address and password.",
        required_env=(), capabilities=("mail.read", "mail.send"),
    ),
    ONEDRIVE: ProviderSpec(
        key=ONEDRIVE, name="Microsoft OneDrive", icon="cloud", auth="oauth",
        description="Store project documents in OneDrive. Each project gets its own folder under /Aayama.",
        required_env=("MS_CLIENT_ID", "MS_CLIENT_SECRET"), capabilities=("files",),
    ),
}


def ms_tenant(s: Settings | None = None) -> str:
    return ((s or get_settings()).ms_tenant or "").strip() or "common"


def oauth_config(provider: str) -> OAuthConfig:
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
        base = f"https://login.microsoftonline.com/{ms_tenant()}/oauth2/v2.0"
        return OAuthConfig(
            authorize_url=f"{base}/authorize", token_url=f"{base}/token",
            scopes=("offline_access", "User.Read", "Files.ReadWrite"),
            extra_authorize_params={"prompt": "select_account", "response_mode": "query"},
        )
    raise KeyError(provider)


def client_credentials(provider: str) -> tuple[str, str]:
    s = get_settings()
    if provider == GMAIL:
        return s.google_client_id.strip(), s.google_client_secret.strip()
    if provider == ONEDRIVE:
        return s.ms_client_id.strip(), s.ms_client_secret.strip()
    raise KeyError(provider)


def redirect_uri() -> str:
    return get_settings().app_base_url.rstrip("/") + "/connect/callback"
