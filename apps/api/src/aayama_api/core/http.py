"""HTTP conventions shared by core and modules: cursor pagination, ETags, idempotency."""

from __future__ import annotations

import base64
import hashlib
import json
import re
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any, Generic, TypeVar

from fastapi import HTTPException, Request, Response
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncConnection
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from aayama_api.core.db import as_json, execute, fetch_one
from aayama_api.core.errors import (
    HTTP_PROBLEMS,
    Conflict,
    PreconditionFailed,
    PreconditionRequired,
    ValidationFailed,
    problem,
)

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


# ---------------------------------------------------------------- request body size limit

MB = 1024 * 1024

# Routes whose bodies may exceed the global limit: (path regex, max bytes). Whiteboard snapshots are
# capped at 5 MB of scene JSON + a 512 KB thumbnail by the module itself; JSON-escaping the thumbnail
# SVG can roughly double it, so allow 16 MB at the HTTP layer and let the module return its own 413.
BODY_LIMIT_OVERRIDES: list[tuple[re.Pattern[str], int]] = [
    (re.compile(r"^/api/v1/workspaces/[^/]+/whiteboards/[^/]+/snapshot$"), 16 * MB),
]


def _mb(n: int) -> str:
    return f"{n / MB:.0f} MB" if n % MB == 0 else f"{n / MB:.1f} MB"


class BodyTooLarge(HTTPException):
    """Raised while streaming a body without Content-Length. An HTTPException so FastAPI re-raises it
    from body parsing (instead of turning it into a 400) and the problem+json handler renders it."""

    def __init__(self, limit: int) -> None:
        super().__init__(413, f"Request body exceeds the {_mb(limit)} limit")
        self.extra = {"limit_bytes": limit}


class BodySizeLimitMiddleware:
    """Rejects request bodies over the configured limit with 413 problem+json.

    A declared Content-Length is checked before the app runs; chunked bodies are counted as they stream."""

    def __init__(self, app: ASGIApp, max_bytes: int,
                 overrides: list[tuple[re.Pattern[str], int]] | None = None) -> None:
        self.app = app
        self.max_bytes = max_bytes
        self.overrides = BODY_LIMIT_OVERRIDES if overrides is None else overrides

    def limit_for(self, path: str) -> int:
        for pattern, limit in self.overrides:
            if pattern.match(path):
                return max(limit, self.max_bytes)
        return self.max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        limit = self.limit_for(path)
        declared = next((v for k, v in scope.get("headers", []) if k == b"content-length"), None)
        if declared is not None:
            try:
                too_big = int(declared) > limit
            except ValueError:
                code, title = HTTP_PROBLEMS[400]
                await problem(400, code, title, "Invalid Content-Length header", path)(scope, receive, send)
                return
            if too_big:
                code, title = HTTP_PROBLEMS[413]
                response = problem(413, code, title, f"Request body exceeds the {_mb(limit)} limit", path,
                                   headers={"Connection": "close"}, limit_bytes=limit)
                await response(scope, receive, send)
                return

        received = 0

        async def _receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise BodyTooLarge(limit)
            return message

        await self.app(scope, _receive, send)
