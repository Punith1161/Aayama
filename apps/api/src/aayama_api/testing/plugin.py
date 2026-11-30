"""Pytest plugin shared by core and module tests (`-p aayama_api.testing.plugin`).

Spins up a real Postgres (TEST_DATABASE_URL in CI, otherwise an embedded `pgserver`),
applies supabase/tests/bootstrap.sql + every migration, and exposes an HTTP client
plus factories for users, organisations and workspaces.
"""

from __future__ import annotations

import os
import tempfile
import time
import uuid
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import asyncpg
import jwt
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

REPO_ROOT = Path(__file__).resolve().parents[5]
JWT_SECRET = "test-secret-test-secret-test-secret-1234"

os.environ.setdefault("SUPABASE_JWT_SECRET", JWT_SECRET)
os.environ.setdefault("JOIN_CODE_PEPPER", "test-pepper")
os.environ.setdefault("RUN_OUTBOX_DISPATCHER", "false")
os.environ.setdefault("LOG_LEVEL", "WARNING")
os.environ["SUPABASE_SERVICE_ROLE_KEY"] = ""   # tests never talk to real storage, whatever .env says


def migration_files() -> list[Path]:
    return sorted((REPO_ROOT / "supabase" / "migrations").glob("*.sql"))


@pytest.fixture(scope="session")
def database_dsn() -> Iterator[str]:
    """A plain postgresql:// DSN for a freshly created, fully migrated database."""
    url = os.environ.get("TEST_DATABASE_URL")
    server = None
    if url is None:
        import pgserver  # dev dependency; CI uses a postgres service container instead

        server = pgserver.get_server(  # type: ignore[attr-defined]
           tempfile.mkdtemp(prefix="aayama-pg-"), cleanup_mode="stop")
        url = server.get_uri()
    yield url
    if server is not None:
        server.cleanup()


async def _migrate(dsn: str) -> str:
    admin = await asyncpg.connect(dsn)
    name = f"aayama_test_{uuid.uuid4().hex[:8]}"
    await admin.execute(f'create database "{name}"')
    await admin.close()
    test_dsn = _with_db(dsn, name)
    conn = await asyncpg.connect(test_dsn)
    try:
        await conn.execute((REPO_ROOT / "supabase" / "tests" / "bootstrap.sql").read_text())
        for f in migration_files():
            try:
                await conn.execute(f.read_text())
            except Exception as exc:
                raise RuntimeError(f"migration {f.name} failed: {exc}") from exc
    finally:
        await conn.close()
    return test_dsn


def _with_db(dsn: str, name: str) -> str:
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit(dsn)
    return urlunsplit((parts.scheme, parts.netloc, "/" + name, parts.query, parts.fragment))


@pytest_asyncio.fixture(scope="session")
async def migrated_dsn(database_dsn: str) -> str:
    return await _migrate(database_dsn)


@pytest_asyncio.fixture(scope="session")
async def engine(migrated_dsn: str) -> AsyncIterator[AsyncEngine]:
    from aayama_api.core import db

    sa_url = migrated_dsn.replace("postgresql://", "postgresql+asyncpg://", 1)
    eng = create_async_engine(sa_url, pool_size=10)
    db.set_engine(eng)
    yield eng
    await eng.dispose()
    db.set_engine(None)


@pytest_asyncio.fixture(scope="session")
async def app(engine: AsyncEngine) -> Any:
    from aayama_api.core.storage import MemoryStorage, set_storage
    from aayama_api.main import create_app

    set_storage(MemoryStorage())
    return create_app(start_dispatcher=False)


@pytest_asyncio.fixture(scope="session")
async def client(app: Any) -> AsyncIterator[AsyncClient]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest_asyncio.fixture(scope="session")
async def dispatcher(app: Any, engine: AsyncEngine) -> Any:
    from aayama_api.core.registry import get_registry
    from aayama_api.main import build_dispatcher

    return build_dispatcher(get_registry())


@dataclass
class TestUser:
    id: uuid.UUID
    email: str
    token: str

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}"}


def make_token(user_id: uuid.UUID, email: str, ttl: int = 3600) -> str:
    now = int(time.time())
    return jwt.encode({"sub": str(user_id), "email": email, "aud": "authenticated", "role": "authenticated",
                       "iat": now, "exp": now + ttl, "user_metadata": {"full_name": email.split("@")[0]}},
                      JWT_SECRET, algorithm="HS256")


@pytest_asyncio.fixture(scope="session")
async def make_user(migrated_dsn: str) -> Any:
    async def _make(name: str | None = None) -> TestUser:
        uid = uuid.uuid4()
        email = f"{name or 'user'}-{uid.hex[:6]}@example.com"
        conn = await asyncpg.connect(migrated_dsn)
        try:
            await conn.execute("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)",
                               uid, email, '{"full_name": "%s"}' % (name or "User"))
        finally:
            await conn.close()
        return TestUser(id=uid, email=email, token=make_token(uid, email))

    return _make


class Api:
    """Thin helpers so tests read like the journeys they exercise."""

    def __init__(self, client: AsyncClient) -> None:
        self.c = client

    async def req(self, method: str, url: str, user: TestUser | None, expect: int | None = None,
                  **kw: Any) -> Any:
        headers = {**(user.headers if user else {}), **kw.pop("headers", {})}
        r = await self.c.request(method, url, headers=headers, **kw)
        if expect is not None:
            assert r.status_code == expect, f"{method} {url} -> {r.status_code}: {r.text}"
        return r.json() if r.content and r.headers.get("content-type", "").endswith("json") else r

    async def create_org(self, user: TestUser, name: str = "Acme") -> dict[str, Any]:
        out: dict[str, Any] = await self.req("POST", "/api/v1/organisations", user, 201, json={"name": name})
        return out

    async def create_workspace(self, user: TestUser, name: str | None = None, *, modules: list[str] | None = None,
                               org_id: Any = None, template: str | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"name": name or f"WS {uuid.uuid4().hex[:6]}"}
        if modules is not None:
            body["modules"] = modules
        if org_id:
            body["org_id"] = str(org_id)
        if template:
            body["template"] = template
        out: dict[str, Any] = await self.req("POST", "/api/v1/workspaces", user, 201, json=body)
        return out

    async def join(self, user: TestUser, code: str) -> dict[str, Any]:
        out: dict[str, Any] = await self.req("POST", "/api/v1/organisations/join", user, 200, json={"code": code})
        return out


@pytest.fixture
def api(client: AsyncClient) -> Api:
    return Api(client)
