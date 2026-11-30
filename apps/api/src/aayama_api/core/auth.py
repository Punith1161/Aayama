"""Supabase JWT verification and the `current_actor` dependency."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any

import jwt
from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.db import execute, get_conn
from aayama_api.core.errors import Unauthenticated
from aayama_api.settings import get_settings


@dataclass(frozen=True)
class Actor:
    id: uuid.UUID
    email: str
    ip: str | None = None
    request_id: str | None = None
    claims: dict[str, Any] = field(default_factory=dict, compare=False, hash=False)


@lru_cache
def _jwks_client(url: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(url, cache_keys=True)


def decode_token(token: str) -> dict[str, Any]:
    s = get_settings()
    try:
        header = jwt.get_unverified_header(token)
        alg = header.get("alg", "HS256")
        if alg == "HS256":
            if not s.supabase_jwt_secret:
                raise Unauthenticated("HS256 tokens are not accepted: SUPABASE_JWT_SECRET is not set")
            key: Any = s.supabase_jwt_secret
        else:
            if not s.supabase_jwks_url:
                raise Unauthenticated("Asymmetric tokens need SUPABASE_JWKS_URL")
            key = _jwks_client(s.supabase_jwks_url).get_signing_key_from_jwt(token).key
        claims: dict[str, Any] = jwt.decode(
            token, key, algorithms=[alg], audience=s.supabase_jwt_audience,
            options={"require": ["exp", "sub"]},
        )
        return claims
    except jwt.PyJWTError as exc:
        raise Unauthenticated("Invalid or expired token") from exc


def _bearer(request: Request) -> str:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise Unauthenticated()
    return token


async def current_actor(request: Request, conn: AsyncConnection = Depends(get_conn)) -> Actor:
    claims = decode_token(_bearer(request))
    try:
        user_id = uuid.UUID(claims["sub"])
    except ValueError as exc:
        raise Unauthenticated("Invalid subject") from exc
    email = str(claims.get("email") or "")
    meta = claims.get("user_metadata") or {}
    # Profile row normally comes from the auth.users trigger; this is a cheap safety net.
    await execute(
        conn,
        """insert into core.users (id, email, display_name, avatar_url)
           select :id, :email, :name, :avatar where exists (select 1 from auth.users where id = :id)
           on conflict (id) do nothing""",
        id=user_id, email=email, name=meta.get("full_name") or meta.get("name") or email.split("@")[0],
        avatar=meta.get("avatar_url"),
    )
    ip = request.client.host if request.client else None
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        ip = fwd.split(",")[0].strip()
    request.state.user_id = str(user_id)
    return Actor(id=user_id, email=email, ip=ip, request_id=getattr(request.state, "request_id", None), claims=claims)
