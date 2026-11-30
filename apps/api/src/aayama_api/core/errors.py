"""Domain errors and their RFC 7807 problem+json mapping."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from aayama_api.settings import get_settings

log = logging.getLogger("aayama.errors")

PROBLEM_BASE = "https://aayama.app/problems/"


class DomainError(Exception):
    status = 400
    code = "bad-request"
    title = "Bad request"

    def __init__(self, detail: str = "", **extra: Any) -> None:
        super().__init__(detail or self.title)
        self.detail = detail or self.title
        self.extra = extra


class NotFound(DomainError):
    status, code, title = 404, "not-found", "Not found"


class Forbidden(DomainError):
    status, code, title = 403, "forbidden", "You do not have permission to do this"


class Unauthenticated(DomainError):
    status, code, title = 401, "unauthenticated", "Sign in required"


class Conflict(DomainError):
    status, code, title = 409, "conflict", "Conflict"


class PreconditionFailed(DomainError):
    status, code, title = 412, "precondition-failed", "The resource changed since you loaded it"


class PreconditionRequired(DomainError):
    status, code, title = 428, "precondition-required", "If-Match header required"


class ValidationFailed(DomainError):
    status, code, title = 422, "validation-failed", "Validation failed"


class PayloadTooLarge(DomainError):
    status, code, title = 413, "payload-too-large", "The request is too large"


class RateLimited(DomainError):
    status, code, title = 429, "rate-limited", "Too many attempts. Try again later"


class ModuleDisabled(DomainError):
    status, code, title = 404, "module-disabled", "This module is not enabled in this workspace"


# Stable problem codes and titles for framework-raised HTTP errors (404 unknown route, 405, 413 …).
HTTP_PROBLEMS: dict[int, tuple[str, str]] = {
    400: ("bad-request", "Bad request"),
    401: ("unauthenticated", "Sign in required"),
    403: ("forbidden", "You do not have permission to do this"),
    404: ("not-found", "Not found"),
    405: ("method-not-allowed", "Method not allowed"),
    406: ("not-acceptable", "Not acceptable"),
    408: ("request-timeout", "Request timed out"),
    409: ("conflict", "Conflict"),
    411: ("length-required", "Content-Length required"),
    412: ("precondition-failed", "The resource changed since you loaded it"),
    413: ("payload-too-large", "The request is too large"),
    415: ("unsupported-media-type", "Unsupported media type"),
    422: ("validation-failed", "Validation failed"),
    429: ("rate-limited", "Too many attempts. Try again later"),
    500: ("internal-error", "Something went wrong on our side"),
    502: ("bad-gateway", "Bad gateway"),
    503: ("service-unavailable", "Service temporarily unavailable"),
    504: ("gateway-timeout", "Gateway timeout"),
}


def problem(status: int, code: str, title: str, detail: str, instance: str, *,
            headers: dict[str, str] | None = None, **extra: Any) -> JSONResponse:
    body = {"type": PROBLEM_BASE + code, "title": title, "status": status, "detail": detail, "instance": instance}
    body.update(extra)
    out = dict(headers or {})
    if status in (429, 503) and "retry_after" in extra:
        out["Retry-After"] = str(extra["retry_after"])
    return JSONResponse(body, status_code=status, media_type="application/problem+json", headers=out)


def _request_id(request: Request) -> dict[str, str]:
    rid = getattr(request.state, "request_id", None)
    return {"request_id": rid} if rid else {}


def internal_error_response(exc: BaseException, path: str, request_id: str | None) -> JSONResponse:
    """500 problem for an unhandled exception. Logs the traceback; the body never carries it.
    Outside production the exception type and message are included to speed up debugging."""
    log.error("unhandled exception", exc_info=(type(exc), exc, exc.__traceback__), extra={"path": path})
    code, title = HTTP_PROBLEMS[500]
    detail = "An unexpected error occurred. It has been logged; please try again."
    if not get_settings().is_production:
        detail = f"{type(exc).__name__}: {exc}"[:500]
    extra = {"request_id": request_id} if request_id else {}
    return problem(500, code, title, detail, path, **extra)


class UnhandledErrorMiddleware:
    """Turns any exception that escapes the routers into a 500 problem+json response.

    Installed inside CORSMiddleware so browsers can read the body (Starlette's own ServerErrorMiddleware
    sits outside CORS, so its 500s look like network failures to the web app)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def _send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, _send)
        except Exception as exc:
            if started:   # too late to change the status; let the server close the connection
                raise
            rid = (scope.get("state") or {}).get("request_id")
            response = internal_error_response(exc, scope.get("path", ""), rid)
            await response(scope, receive, send)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(DomainError)
    async def _domain(request: Request, exc: DomainError) -> JSONResponse:
        extra = {**_request_id(request), **exc.extra}
        return problem(exc.status, exc.code, exc.title, exc.detail, request.url.path, **extra)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        errors = [{"loc": list(e["loc"]), "msg": e["msg"], "type": e["type"]} for e in exc.errors()]
        return problem(422, "validation-failed", "Validation failed", "Request body or parameters are invalid",
                       request.url.path, errors=errors, **_request_id(request))

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code, title = HTTP_PROBLEMS.get(exc.status_code, (f"http-{exc.status_code}", str(exc.detail)))
        detail = str(exc.detail) if exc.detail else title
        extra: dict[str, Any] = dict(getattr(exc, "extra", None) or {})
        return problem(exc.status_code, code, title, detail, request.url.path,
                       headers=dict(exc.headers or {}), **extra, **_request_id(request))

    @app.exception_handler(IntegrityError)
    async def _integrity(request: Request, exc: IntegrityError) -> JSONResponse:
        return problem(409, "conflict", "Conflict", "The change conflicts with existing data", request.url.path,
                       **_request_id(request))

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        # Fallback only: UnhandledErrorMiddleware normally answers first (and adds CORS headers).
        return internal_error_response(exc, request.url.path, getattr(request.state, "request_id", None))
