"""Encrypting connection secrets at rest (Fernet = AES-128-CBC + HMAC-SHA256).

Key material, in order of preference:

1. CONNECTIVITY_ENCRYPTION_KEY (optional) — used exactly as before, so rows sealed with it keep working.
2. Otherwise a key derived with HKDF (distinct salt/info label) from a server secret that is already
   required for the API to run: SUPABASE_SERVICE_ROLE_KEY, else JOIN_CODE_PEPPER, else SUPABASE_JWT_SECRET.

New values are always sealed with the first available key; opening tries every available key
(MultiFernet), so rows survive e.g. adding an explicit key later or the service-role key being set.
Each sealed payload also carries the workspace id and provider it belongs to; `unseal` refuses a
payload that was copied onto another row.
"""

from __future__ import annotations

import base64
import json
import uuid
from functools import lru_cache
from typing import Any

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from aayama_api.sdk import get_settings

ENV_KEY = "CONNECTIVITY_ENCRYPTION_KEY"
MIN_KEY_LENGTH = 16
# Server secrets a key may be derived from, most preferred first (settings attribute names).
DERIVE_FROM = ("supabase_service_role_key", "join_code_pepper", "supabase_jwt_secret")
_DEV_PEPPER = "dev-pepper-change-me"   # the settings default; never trusted in production


class SealError(Exception):
    """The secret could not be opened (wrong key, tampered or moved row)."""


@lru_cache(maxsize=8)
def _fernet(raw_key: str, derived: bool = False) -> Fernet:
    # Explicit key: the original (v1) derivation, unchanged for backward compatibility.
    info = b"connection-secrets-derived-v1" if derived else b"connection-secrets-v1"
    salt = b"aayama-connectivity-derived" if derived else b"aayama-connectivity"
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=info).derive(raw_key.encode())
    return Fernet(base64.urlsafe_b64encode(key))


def _keys() -> list[Fernet]:
    """Every usable key, the one used for new values first."""
    s = get_settings()
    keys: list[Fernet] = []
    explicit = (s.connectivity_encryption_key or "").strip()
    if len(explicit) >= MIN_KEY_LENGTH:
        keys.append(_fernet(explicit))
    for name in DERIVE_FROM:
        value = str(getattr(s, name, "") or "").strip()
        if not value or (name == "join_code_pepper" and value == _DEV_PEPPER and s.is_production):
            continue
        keys.append(_fernet(f"{name}:{value}", True))
    return keys


def key_source() -> str | None:
    """Where the sealing key comes from (env var name), or None when no secret is available."""
    s = get_settings()
    if len((s.connectivity_encryption_key or "").strip()) >= MIN_KEY_LENGTH:
        return ENV_KEY
    for name in DERIVE_FROM:
        value = str(getattr(s, name, "") or "").strip()
        if value and not (name == "join_code_pepper" and value == _DEV_PEPPER and s.is_production):
            return name.upper()
    return None


def encryption_configured() -> bool:
    return key_source() is not None


def _current() -> MultiFernet:
    keys = _keys()
    if not keys:
        raise SealError(f"No encryption key is available: set {ENV_KEY} (or JOIN_CODE_PEPPER / "
                        "SUPABASE_SERVICE_ROLE_KEY) on the server")
    return MultiFernet(keys)


def seal(workspace_id: uuid.UUID, provider: str, secret: dict[str, Any]) -> str:
    body = json.dumps({"ws": str(workspace_id), "p": provider, "s": secret}, separators=(",", ":"))
    return _current().encrypt(body.encode()).decode()


def unseal(workspace_id: uuid.UUID, provider: str, token: str) -> dict[str, Any]:
    try:
        body = json.loads(_current().decrypt(token.encode()))
    except (InvalidToken, ValueError) as exc:
        raise SealError("stored secret could not be decrypted") from exc
    if body.get("ws") != str(workspace_id) or body.get("p") != provider:
        raise SealError("stored secret belongs to another connection")
    secret = body.get("s")
    if not isinstance(secret, dict):
        raise SealError("stored secret is malformed")
    return secret


def seal_text(value: str) -> str:
    return _current().encrypt(value.encode()).decode()


def unseal_text(token: str) -> str:
    try:
        return _current().decrypt(token.encode()).decode()
    except InvalidToken as exc:
        raise SealError("value could not be decrypted") from exc
