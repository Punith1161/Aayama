"""Encrypting connection secrets at rest (Fernet = AES-128-CBC + HMAC-SHA256).

The Fernet key is derived from CONNECTIVITY_ENCRYPTION_KEY with HKDF, so any long random string
works as the env value. Each sealed payload also carries the workspace id and provider it belongs
to; `unseal` refuses a payload that was copied onto another row.
"""

from __future__ import annotations

import base64
import json
import uuid
from functools import lru_cache
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from aayama_api.sdk import get_settings

ENV_KEY = "CONNECTIVITY_ENCRYPTION_KEY"
MIN_KEY_LENGTH = 16


class SealError(Exception):
    """The secret could not be opened (wrong key, tampered or moved row)."""


@lru_cache(maxsize=4)
def _fernet(raw_key: str) -> Fernet:
    derived = HKDF(algorithm=hashes.SHA256(), length=32, salt=b"aayama-connectivity",
                   info=b"connection-secrets-v1").derive(raw_key.encode())
    return Fernet(base64.urlsafe_b64encode(derived))


def encryption_configured() -> bool:
    return len(get_settings().connectivity_encryption_key.strip()) >= MIN_KEY_LENGTH


def _current() -> Fernet:
    key = get_settings().connectivity_encryption_key.strip()
    if len(key) < MIN_KEY_LENGTH:
        raise SealError(f"{ENV_KEY} is not set (or shorter than {MIN_KEY_LENGTH} characters)")
    return _fernet(key)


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
