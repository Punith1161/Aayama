"""problem+json error handlers, the 500 catch-all and the request body size limit (no database needed)."""

from __future__ import annotations

import re

import pytest
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from httpx import ASGITransport, AsyncClient
from pydantic import BaseModel

from aayama_api.core.errors import (
    NotFound,
    RateLimited,
    UnhandledErrorMiddleware,
    ValidationFailed,
    install_error_handlers,
)
from aayama_api.core.http import BODY_LIMIT_OVERRIDES, BodySizeLimitMiddleware
from aayama_api.settings import get_settings

PROBLEM = "application/problem+json"
ORIGIN = "http://localhost:3000"


class Item(BaseModel):
    name: str
    qty: int


def make_app(max_bytes: int = 1024) -> FastAPI:
    app = FastAPI()
    app.add_middleware(BodySizeLimitMiddleware, max_bytes=max_bytes,
                       overrides=[(re.compile(r"^/big$"), 4096)])
    app.add_middleware(UnhandledErrorMiddleware)
    app.add_middleware(CORSMiddleware, allow_origins=[ORIGIN], allow_methods=["*"], allow_headers=["*"])
    install_error_handlers(app)

    @app.get("/missing")
    async def missing() -> None:
        raise NotFound("Task not found")

    @app.get("/bad")
    async def bad() -> None:
        raise ValidationFailed("Cursor is invalid")

    @app.get("/limited")
    async def limited() -> None:
        raise RateLimited(retry_after=30)

    @app.get("/boom")
    async def boom() -> None:
        raise RuntimeError("secret connection string postgres://user:pw@db")

    @app.post("/items")
    async def items(item: Item) -> dict[str, str]:
        return {"name": item.name}

    @app.post("/big")
    async def big(item: Item) -> dict[str, str]:
        return {"name": item.name}

    return app


@pytest.fixture
async def http() -> AsyncClient:
    transport = ASGITransport(app=make_app(), raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


def assert_problem(r, status: int, code: str) -> dict:
    assert r.status_code == status, r.text
    assert r.headers["content-type"].startswith(PROBLEM)
    body = r.json()
    assert body["status"] == status
    assert body["type"].endswith("/" + code)
    assert body["title"] and body["detail"] and body["instance"]
    return body


async def test_domain_errors(http: AsyncClient):
    body = assert_problem(await http.get("/missing"), 404, "not-found")
    assert body["detail"] == "Task not found"
    assert_problem(await http.get("/bad"), 422, "validation-failed")


async def test_unknown_route_and_method(http: AsyncClient):
    assert_problem(await http.get("/nope"), 404, "not-found")
    r = await http.delete("/missing")
    assert_problem(r, 405, "method-not-allowed")
    assert "GET" in r.headers["allow"]


async def test_request_validation_lists_fields(http: AsyncClient):
    body = assert_problem(await http.post("/items", json={"name": "x", "qty": "many"}), 422, "validation-failed")
    assert body["errors"][0]["loc"] == ["body", "qty"]


async def test_malformed_json_is_problem(http: AsyncClient):
    r = await http.post("/items", content=b"{not json", headers={"content-type": "application/json"})
    assert r.status_code in (400, 422)
    assert r.headers["content-type"].startswith(PROBLEM)


async def test_rate_limited_sets_retry_after(http: AsyncClient):
    r = await http.get("/limited")
    body = assert_problem(r, 429, "rate-limited")
    assert r.headers["retry-after"] == "30"
    assert body["retry_after"] == 30


async def test_unhandled_error_is_500_problem_with_cors(http: AsyncClient):
    r = await http.get("/boom", headers={"origin": ORIGIN})
    body = assert_problem(r, 500, "internal-error")
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert "Traceback" not in r.text and "\n  File " not in body["detail"]


async def test_unhandled_error_hides_details_in_production(http: AsyncClient, monkeypatch):
    monkeypatch.setattr(get_settings(), "app_env", "production")
    r = await http.get("/boom")
    body = assert_problem(r, 500, "internal-error")
    assert "secret" not in r.text and "RuntimeError" not in body["detail"]


async def test_body_over_limit_by_content_length(http: AsyncClient):
    r = await http.post("/items", json={"name": "x" * 2000, "qty": 1}, headers={"origin": ORIGIN})
    body = assert_problem(r, 413, "payload-too-large")
    assert body["limit_bytes"] == 1024
    assert r.headers["access-control-allow-origin"] == ORIGIN


async def test_chunked_body_over_limit(http: AsyncClient):
    async def chunks():
        for _ in range(4):
            yield b"x" * 512

    r = await http.post("/items", content=chunks(), headers={"content-type": "application/json"})
    assert_problem(r, 413, "payload-too-large")


async def test_body_under_limit_and_route_override(http: AsyncClient):
    assert (await http.post("/items", json={"name": "ok", "qty": 1})).status_code == 200
    payload = {"name": "x" * 2000, "qty": 1}
    assert (await http.post("/big", json=payload)).status_code == 200
    assert (await http.post("/big", json={"name": "x" * 5000, "qty": 1})).status_code == 413


async def test_get_requests_skip_limit(http: AsyncClient):
    assert (await http.get("/missing")).status_code == 404


def test_whiteboard_snapshot_override_covers_module_cap():
    mw = BodySizeLimitMiddleware(app=FastAPI(), max_bytes=10 * 1024 * 1024)
    path = "/api/v1/workspaces/0f0f/whiteboards/abcd/snapshot"
    assert any(p.match(path) for p, _ in BODY_LIMIT_OVERRIDES)
    assert mw.limit_for(path) >= 5 * 1024 * 1024 + 512 * 1024
    assert mw.limit_for("/api/v1/workspaces/0f0f/tasks") == 10 * 1024 * 1024


def test_default_limit_is_generous():
    assert get_settings().max_request_body_bytes >= 10 * 1024 * 1024
