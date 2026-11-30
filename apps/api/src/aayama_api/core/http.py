"""HTTP conventions shared by core and modules: cursor pagination, ETags, idempotency."""

from __future__ import annotations

import base64
import hashlib
import json
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any, Generic, TypeVar

from fastapi import Request, Response
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.db import as_json, execute, fetch_one
from aayama_api.core.errors import Conflict, PreconditionFailed, PreconditionRequired, ValidationFailed

T = TypeVar("T")


class Page(BaseModel, Generic[T]):
    items: list[T]
    next_cursor: str | None = None


def encode_cursor(*values: Any) -> str:
    raw = json.dumps([v.isoformat() if isinstance(v, datetime) else str(v) for v in values])
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def decode_cursor(cursor: str | None) -> list[str] | None:
    if not cursor:
        return None
    try:
        pad = "=" * (-len(cursor) % 4)
        data = json.loads(base64.urlsafe_b64decode(cursor + pad))
        if not isinstance(data, list):
            raise ValueError
        return [str(v) for v in data]
    except ValueError as exc:
        raise ValidationFailed("Invalid cursor") from exc


def clamp_limit(limit: int | None, default: int = 50, maximum: int = 200) -> int:
    return max(1, min(limit or default, maximum))


def etag_of(*parts: Any) -> str:
    digest = hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:20]
    return f'W/"{digest}"'


def set_etag(response: Response, etag: str) -> None:
    response.headers["ETag"] = etag


def check_if_match(request: Request, current: str, *, required: bool = False) -> None:
    """Lost-update protection. Clients send the ETag they loaded as If-Match."""
    header = request.headers.get("if-match")
    if header is None:
        if required:
            raise PreconditionRequired()
        return
    if header.strip() != "*" and current not in [h.strip() for h in header.split(",")]:
        raise PreconditionFailed()


async def idempotent(
    conn: AsyncConnection,
    request: Request,
    user_id: uuid.UUID,
    body: Any,
    produce: Callable[[], Awaitable[Any]],
    status_code: int = 201,
) -> Any:
    """Run `produce` once per Idempotency-Key. A repeat with the same key and body returns the
    stored result; the same key with a different body is a 409."""
    key = request.headers.get("idempotency-key")
    if not key:
        return await produce()
    req_hash = hashlib.sha256(as_json(jsonable_encoder(body)).encode()).hexdigest()
    existing = await fetch_one(
        conn, "select request_hash, response_body from core.idempotency_keys where user_id = :u and key = :k",
        u=user_id, k=key,
    )
    if existing is not None:
        if existing["request_hash"] != req_hash:
            raise Conflict("Idempotency-Key was reused with a different request")
        return existing["response_body"]
    result = await produce()
    await execute(
        conn,
        """insert into core.idempotency_keys (user_id, key, method, path, request_hash, response_status, response_body)
           values (:u, :k, :m, :p, :h, :s, cast(:b as jsonb))""",
        u=user_id, k=key, m=request.method, p=request.url.path, h=req_hash, s=status_code,
        b=as_json(jsonable_encoder(result)),
    )
    return result
