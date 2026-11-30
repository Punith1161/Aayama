"""Per-user dashboard layout, presets and navigation preferences."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor
from aayama_api.core.db import get_conn
from aayama_api.core.errors import PreconditionFailed
from aayama_api.core.permissions.authorizer import require
from aayama_api.core.registry import get_registry
from aayama_api.core.schemas import LayoutBody, NavBody, PresetBody
from aayama_api.core.services import dashboard as svc

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["dashboard"])


def _etag(revision: int) -> str:
    return f'"layout-{revision}"'


def _revision_from(request: Request) -> int | None:
    header = request.headers.get("if-match")
    if not header or header.strip() == "*":
        return None
    try:
        return int(header.strip().strip('"').removeprefix("W/").strip('"').removeprefix("layout-"))
    except ValueError as exc:
        raise PreconditionFailed("Malformed If-Match") from exc


@router.get("/dashboard/layout")
async def get_layout(workspace_id: uuid.UUID, response: Response, actor: Actor = Depends(require("workspace.read")),
                     conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    out = await svc.get_layout(conn, get_registry(), actor.id, workspace_id)
    response.headers["ETag"] = _etag(out["revision"])
    return out


# Layout is a personal view: viewers may customise theirs, so only workspace.read is required,
# and edits are allowed even in archived workspaces (they change nothing shared).
@router.put("/dashboard/layout")
async def put_layout(workspace_id: uuid.UUID, body: LayoutBody, request: Request, response: Response,
                     actor: Actor = Depends(require("workspace.read")),
                     conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    out = await svc.put_layout(conn, get_registry(), actor.id, workspace_id, body.model_dump(),
                               _revision_from(request))
    response.headers["ETag"] = _etag(out["revision"])
    return out


@router.delete("/dashboard/layout", status_code=204)
async def reset_layout(workspace_id: uuid.UUID, actor: Actor = Depends(require("workspace.read")),
                       conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.reset_layout(conn, actor.id, workspace_id)
    return Response(status_code=204)


@router.get("/dashboard/presets")
async def presets(workspace_id: uuid.UUID, actor: Actor = Depends(require("workspace.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> list[dict[str, Any]]:
    return await svc.list_presets(conn, get_registry(), actor.id, workspace_id)


@router.post("/dashboard/presets", status_code=201)
async def save_preset(workspace_id: uuid.UUID, body: PresetBody, actor: Actor = Depends(require("workspace.read")),
                      conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.save_preset(conn, get_registry(), actor.id, workspace_id, body.name, body.layout.model_dump())


@router.delete("/dashboard/presets/{preset_id}", status_code=204)
async def delete_preset(workspace_id: uuid.UUID, preset_id: uuid.UUID,
                        actor: Actor = Depends(require("workspace.read")),
                        conn: AsyncConnection = Depends(get_conn)) -> Response:
    await svc.delete_preset(conn, actor.id, workspace_id, preset_id)
    return Response(status_code=204)


@router.get("/nav")
async def get_nav(workspace_id: uuid.UUID, actor: Actor = Depends(require("workspace.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.get_nav(conn, actor.id, workspace_id)


@router.put("/nav")
async def put_nav(workspace_id: uuid.UUID, body: NavBody, actor: Actor = Depends(require("workspace.read")),
                  conn: AsyncConnection = Depends(get_conn)) -> dict[str, Any]:
    return await svc.put_nav(conn, actor.id, workspace_id, body.model_dump())
