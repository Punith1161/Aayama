from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, check_if_match, idempotent, module_context, set_etag

from . import service
from .schemas import FavouriteState, Note, NoteCreate, NotePage, NoteUpdate

router = APIRouter()
# Handlers authorise in the service with ctx.ensure(...) using the note's project, so project guests
# (no workspace role) can reach the notes of their projects.
ctx_dep = module_context("notes")


@router.get("/notes", response_model=NotePage)
async def list_notes(q: str | None = Query(None, max_length=200), tag: str | None = None,
                     project_id: uuid.UUID | None = None, favourites: bool = False,
                     limit: int | None = Query(None, ge=1, le=100), cursor: str | None = None,
                     ctx: ModuleContext = Depends(ctx_dep)) -> NotePage:
    return await service.list_notes(ctx, q=q, tag=tag, project_id=project_id, favourites=favourites, limit=limit,
                                    cursor=cursor)


@router.get("/notes/tags")
async def list_tags(ctx: ModuleContext = Depends(ctx_dep)) -> list[dict[str, Any]]:
    return await service.list_tags(ctx)


@router.post("/notes", status_code=201)
async def create_note(body: NoteCreate, request: Request, response: Response,
                      ctx: ModuleContext = Depends(ctx_dep)) -> Any:
    await ctx.ensure("note.create", project_id=body.project_id)

    async def produce() -> dict[str, Any]:
        note, tag = await service.create_note(ctx, body)
        response.headers["ETag"] = tag
        return note.model_dump(mode="json")

    return await idempotent(ctx.conn, request, ctx.actor.id, body, produce)


@router.get("/notes/by-slug/{slug}", response_model=Note)
async def get_by_slug(slug: str, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Note:
    note, tag = await service.get_by_slug(ctx, slug)
    set_etag(response, tag)
    return note


@router.get("/notes/{note_id}", response_model=Note)
async def get_note(note_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Note:
    note, tag = await service.get_note(ctx, note_id)
    set_etag(response, tag)
    return note


@router.patch("/notes/{note_id}", response_model=Note)
async def update_note(note_id: uuid.UUID, body: NoteUpdate, request: Request, response: Response,
                      ctx: ModuleContext = Depends(ctx_dep)) -> Note:
    note, tag = await service.update_note(ctx, note_id, body, lambda current: check_if_match(request, current))
    set_etag(response, tag)
    return note


@router.delete("/notes/{note_id}", status_code=204)
async def delete_note(note_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_note(ctx, note_id)
    return Response(status_code=204)


@router.put("/notes/{note_id}/favourite", response_model=FavouriteState)
async def favourite(note_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> FavouriteState:
    return await service.set_favourite(ctx, note_id, True)


@router.delete("/notes/{note_id}/favourite", response_model=FavouriteState)
async def unfavourite(note_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> FavouriteState:
    return await service.set_favourite(ctx, note_id, False)
