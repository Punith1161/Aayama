from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, idempotent, module_context, set_etag

from . import domain, service
from .schemas import Board, BoardCreate, BoardPage, BoardPatch, SaveResult, SnapshotPut

router = APIRouter(prefix="/whiteboards")
# Board-specific routes authorise inside the service, after loading the board, because the capability check
# is project-aware (a project guest may edit a board in their project).
ctx_dep = module_context("whiteboards")


@router.get("", response_model=BoardPage)
async def list_boards(limit: int | None = Query(None, ge=1, le=100), cursor: str | None = None,
                      project_id: uuid.UUID | None = None, q: str | None = Query(None, max_length=200),
                      ctx: ModuleContext = Depends(ctx_dep)) -> BoardPage:
    await ctx.ensure("whiteboard.read", project_id=project_id)
    return await service.list_boards(ctx, limit=limit, cursor=cursor, project_id=project_id, q=q)


@router.post("", status_code=201, response_model=Board)
async def create_board(body: BoardCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Board:
    await ctx.ensure("whiteboard.create", project_id=body.project_id)
    out: Board = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_board(ctx, body))
    return out


@router.get("/{board_id}", response_model=Board)
async def get_board(board_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Board:
    board = await service.get_board(ctx, board_id)   # ctx.ensure("whiteboard.read", project_id=board's project)
    set_etag(response, domain.revision_etag(board.revision))
    return board


@router.patch("/{board_id}", response_model=Board)
async def update_board(board_id: uuid.UUID, body: BoardPatch, ctx: ModuleContext = Depends(ctx_dep)) -> Board:
    return await service.update_board(ctx, board_id, body)   # ctx.ensure("whiteboard.update", project-aware)


@router.put("/{board_id}/snapshot", response_model=SaveResult)
async def save_snapshot(board_id: uuid.UUID, body: SnapshotPut, request: Request, response: Response,
                        ctx: ModuleContext = Depends(ctx_dep)) -> SaveResult:
    out = await service.save_snapshot(ctx, board_id, body, request)   # ctx.ensure("whiteboard.update") + If-Match
    set_etag(response, domain.revision_etag(out.revision))
    return out


@router.delete("/{board_id}", status_code=204)
async def delete_board(board_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_board(ctx, board_id)   # ctx.ensure("whiteboard.delete", project-aware)
    return Response(status_code=204)
