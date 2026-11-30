"""FastAPI application factory."""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from aayama_api.core.db import fetch_val, get_engine
from aayama_api.core.errors import UnhandledErrorMiddleware, install_error_handlers
from aayama_api.core.events import Dispatcher
from aayama_api.core.http import BodySizeLimitMiddleware
from aayama_api.core.jobs import JobRunner
from aayama_api.core.observability import configure_logging, init_sentry, install_middleware
from aayama_api.core.registry import ModuleRegistry, get_registry, set_registry
from aayama_api.core.routers import dashboard, links, me, organisations, projects, workspaces
from aayama_api.settings import get_settings


def build_registry() -> ModuleRegistry:
    reg = ModuleRegistry()
    reg.discover(get_settings().modules_path)
    return reg


def build_dispatcher(registry: ModuleRegistry) -> Dispatcher:
    s = get_settings()
    return Dispatcher(get_engine(), registry.bus, max_attempts=s.outbox_max_attempts,
                      enabled_check=registry.is_enabled)


def create_app(registry: ModuleRegistry | None = None, *, start_dispatcher: bool | None = None) -> FastAPI:
    s = get_settings()
    configure_logging(s.log_level)
    init_sentry(s.sentry_dsn, s.app_env)
    reg = registry or build_registry()
    set_registry(reg)
    run_dispatcher = s.run_outbox_dispatcher if start_dispatcher is None else start_dispatcher

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        dispatcher = build_dispatcher(reg)
        jobs = JobRunner(get_engine(), reg)
        app.state.dispatcher, app.state.jobs = dispatcher, jobs
        if run_dispatcher:
            dispatcher.start(s.outbox_poll_interval_seconds)
            jobs.start(s.jobs_interval_seconds)
        yield
        if run_dispatcher:
            await dispatcher.stop()
            await jobs.stop()

    app = FastAPI(
        title="Aayama API", version="0.1.0", lifespan=lifespan,
        openapi_url="/api/v1/openapi.json", docs_url="/api/v1/docs", redoc_url=None,
    )
    # Order: middleware added first runs innermost. Both sit inside CORS so their responses carry CORS headers.
    app.add_middleware(BodySizeLimitMiddleware, max_bytes=s.max_request_body_bytes)
    app.add_middleware(UnhandledErrorMiddleware)
    app.add_middleware(
        CORSMiddleware, allow_origins=s.cors_origins, allow_credentials=True,
        allow_methods=["*"], allow_headers=["*"], expose_headers=["ETag", "X-Request-ID", "Retry-After"],
    )
    # Outermost: compress JSON responses (lists, dashboards) for the browser. Small bodies are left as-is.
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)
    install_middleware(app)
    install_error_handlers(app)
    for r in (me.router, organisations.router, workspaces.router, projects.router, dashboard.router, links.router):
        app.include_router(r)
    reg.mount(app)

    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz", include_in_schema=False)
    async def readyz() -> JSONResponse:
        checks: dict[str, str] = {}
        try:
            async with get_engine().connect() as conn:
                await conn.execute(text("select 1"))
                lag = await fetch_val(conn, "select coalesce(extract(epoch from now() - min(occurred_at)), 0) "
                                            "from core.outbox where published_at is null and dead_lettered_at is null")
                checks["database"] = "ok"
                checks["outbox_lag_seconds"] = str(round(float(lag or 0), 1))
        except Exception as exc:  # readiness must report, not raise
            checks["database"] = f"error: {type(exc).__name__}"
        if s.redis_url:
            checks["redis"] = "not-checked (phase 6)"
        ok = checks.get("database") == "ok"
        return JSONResponse({"status": "ok" if ok else "degraded", "checks": checks}, status_code=200 if ok else 503)

    @app.get("/api/v1/meta", include_in_schema=False)
    async def meta() -> dict[str, object]:
        return {"version": app.version, "modules": [f"{m.key}@{m.version}" for m in get_registry().manifests()]}

    return app


def app_factory() -> FastAPI:
    """Entry point for `uvicorn --factory aayama_api.main:app_factory`."""
    return create_app()
