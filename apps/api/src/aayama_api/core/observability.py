"""Structured JSON logs with request/trace ids, security headers, optional Sentry + OTel."""

from __future__ import annotations

import contextvars
import hashlib
import json
import logging
import sys
import time
import uuid
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response

request_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_id", default=None)
user_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("user_id", default=None)

SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
}


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
            "request_id": request_id_var.get(),
            "user": hashlib.sha256(u.encode()).hexdigest()[:16] if (u := user_id_var.get()) else None,
        }
        for key in ("module", "consumer", "event", "status", "path", "duration_ms", "method", "modules"):
            if key in record.__dict__ and key != "module":
                payload[key] = record.__dict__[key]
        if record.exc_info:
            payload["exc"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str)


def configure_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level)


def install_middleware(app: FastAPI) -> None:
    access = logging.getLogger("aayama.access")

    @app.middleware("http")
    async def _request_context(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        rid = request.headers.get("x-request-id") or uuid.uuid4().hex
        request.state.request_id = rid
        token = request_id_var.set(rid)
        start = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            request_id_var.reset(token)
        user = getattr(request.state, "user_id", None)
        user_id_var.set(user)
        response.headers["X-Request-ID"] = rid
        for k, v in SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        if request.url.path not in ("/healthz", "/readyz"):
            access.info("request", extra={"method": request.method, "path": request.url.path,
                                          "status": response.status_code,
                                          "duration_ms": round((time.perf_counter() - start) * 1000, 1)})
        return response


def init_sentry(dsn: str, env: str) -> None:
    if not dsn:
        return
    import sentry_sdk
    sentry_sdk.init(dsn=dsn, environment=env, traces_sample_rate=0.1)  # PII off by default
