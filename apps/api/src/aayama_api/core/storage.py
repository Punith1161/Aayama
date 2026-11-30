"""File storage Strategy (§12): Supabase Storage in deployed envs, in-memory for tests/local.

Buckets are private. Clients upload and download through short-lived signed URLs (5 minutes, §14);
the API never streams file bytes itself.
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field
from typing import Protocol

import httpx

from aayama_api.settings import get_settings

ALLOWED_MIME_PREFIXES = ("image/", "application/pdf", "text/", "application/vnd.openxmlformats",
                         "application/msword", "application/vnd.ms-excel", "application/zip", "audio/", "video/")
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
SIGNED_URL_TTL_SECONDS = 300


class StorageError(Exception):
    pass


@dataclass(frozen=True)
class SignedUpload:
    url: str
    path: str
    token: str | None = None
    expires_in: int = SIGNED_URL_TTL_SECONDS


class StorageBackend(Protocol):
    async def signed_upload(self, bucket: str, path: str) -> SignedUpload: ...
    async def signed_download(self, bucket: str, path: str, filename: str | None = None) -> str: ...
    async def delete(self, bucket: str, paths: list[str]) -> None: ...


def check_upload(mime_type: str, size_bytes: int) -> None:
    if size_bytes <= 0 or size_bytes > MAX_UPLOAD_BYTES:
        raise StorageError(f"Files must be between 1 byte and {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
    if not mime_type.startswith(ALLOWED_MIME_PREFIXES):
        raise StorageError(f"File type {mime_type} is not allowed")


def object_path(workspace_id: uuid.UUID, module_key: str, filename: str) -> str:
    safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in filename)[-120:] or "file"
    return f"{workspace_id}/{module_key}/{uuid.uuid4().hex}/{safe}"


class SupabaseStorage:
    def __init__(self, url: str, service_key: str) -> None:
        self.base = url.rstrip("/") + "/storage/v1"
        self.headers = {"Authorization": f"Bearer {service_key}", "apikey": service_key}

    async def signed_upload(self, bucket: str, path: str) -> SignedUpload:
        async with httpx.AsyncClient(timeout=5.0) as c:
            r = await c.post(f"{self.base}/object/upload/sign/{bucket}/{path}", headers=self.headers)
        if r.status_code >= 300:
            raise StorageError(f"storage sign upload failed: {r.status_code}")
        data = r.json()
        return SignedUpload(url=f"{self.base}{data['url']}", path=path, token=data.get("token"))

    async def signed_download(self, bucket: str, path: str, filename: str | None = None) -> str:
        body: dict[str, object] = {"expiresIn": SIGNED_URL_TTL_SECONDS}
        async with httpx.AsyncClient(timeout=5.0) as c:
            r = await c.post(f"{self.base}/object/sign/{bucket}/{path}", headers=self.headers, json=body)
        if r.status_code >= 300:
            raise StorageError(f"storage sign download failed: {r.status_code}")
        url = f"{self.base}{r.json()['signedURL']}"
        return f"{url}&download={filename}" if filename else url

    async def delete(self, bucket: str, paths: list[str]) -> None:
        if not paths:
            return
        async with httpx.AsyncClient(timeout=5.0) as c:
            await c.request("DELETE", f"{self.base}/object/{bucket}", headers=self.headers, json={"prefixes": paths})


@dataclass
class MemoryStorage:
    """Test/local double. Records operations; URLs are fake but well-formed."""

    objects: dict[str, float] = field(default_factory=dict)

    async def signed_upload(self, bucket: str, path: str) -> SignedUpload:
        self.objects[f"{bucket}/{path}"] = time.time()
        return SignedUpload(url=f"memory://{bucket}/{path}?upload", path=path, token="test")  # noqa: S106 - fake token for the in-memory double

    async def signed_download(self, bucket: str, path: str, filename: str | None = None) -> str:
        return f"memory://{bucket}/{path}?expires={SIGNED_URL_TTL_SECONDS}"

    async def delete(self, bucket: str, paths: list[str]) -> None:
        for p in paths:
            self.objects.pop(f"{bucket}/{p}", None)


_storage: StorageBackend | None = None


def get_storage() -> StorageBackend:
    global _storage
    if _storage is None:
        s = get_settings()
        _storage = SupabaseStorage(s.supabase_url, s.supabase_service_role_key) if s.supabase_service_role_key \
            else MemoryStorage()
    return _storage


def set_storage(backend: StorageBackend | None) -> None:
    global _storage
    _storage = backend
