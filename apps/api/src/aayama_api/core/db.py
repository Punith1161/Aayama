"""Database engine, unit of work, and small query helpers.

Every request gets ONE connection inside ONE transaction (the unit of work). Business
writes, outbox events, and audit rows share that transaction, so they commit or roll back
together. Repositories build SQL; routers never do.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Mapping
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from aayama_api.settings import get_settings

_engine: AsyncEngine | None = None


def get_engine() -> AsyncEngine:
    global _engine
    if _engine is None:
        s = get_settings()
        _engine = create_async_engine(s.database_url, pool_size=s.db_pool_size, pool_pre_ping=True)
    return _engine


def set_engine(engine: AsyncEngine | None) -> None:
    """Used by tests to point the app at a throwaway database."""
    global _engine
    _engine = engine


async def get_conn() -> AsyncIterator[AsyncConnection]:
    """FastAPI dependency: a connection inside a transaction committed on success."""
    async with get_engine().begin() as conn:
        yield conn


def _row(r: Any) -> dict[str, Any]:
    return dict(r._mapping)


async def fetch_one(conn: AsyncConnection, sql: str, **params: Any) -> dict[str, Any] | None:
    res = await conn.execute(text(sql), params)
    row = res.first()
    return _row(row) if row is not None else None


async def fetch_all(conn: AsyncConnection, sql: str, **params: Any) -> list[dict[str, Any]]:
    res = await conn.execute(text(sql), params)
    return [_row(r) for r in res.fetchall()]


async def fetch_val(conn: AsyncConnection, sql: str, **params: Any) -> Any:
    res = await conn.execute(text(sql), params)
    return res.scalar()


async def execute(conn: AsyncConnection, sql: str, **params: Any) -> int:
    res = await conn.execute(text(sql), params)
    return int(res.rowcount or 0)


def as_json(value: Mapping[str, Any] | list[Any] | None) -> str:
    """Serialise a value for a `cast(:p as jsonb)` parameter."""
    return json.dumps(value if value is not None else {}, default=str)
