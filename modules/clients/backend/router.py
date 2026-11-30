from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, check_if_match, idempotent, module_context, set_etag

from . import service
from .schemas import Client, ClientCreate, ClientDetail, ClientPage, ClientPatch, Contact, ContactIn, ContactPatch

router = APIRouter()
ctx_dep = module_context("clients")


@router.get("/clients", response_model=ClientPage)
async def list_clients(q: str | None = Query(None, max_length=200), include_archived: bool = False,
                       limit: int | None = Query(None, ge=1, le=200), cursor: str | None = None,
                       ctx: ModuleContext = Depends(ctx_dep)) -> ClientPage:
    await ctx.ensure("client.read")
    return await service.list_clients(ctx, q=q, include_archived=include_archived, limit=limit, cursor=cursor)


@router.get("/clients/recent", response_model=list[Client])
async def recent_clients(limit: int = Query(5, ge=1, le=20), ctx: ModuleContext = Depends(ctx_dep)) -> list[Client]:
    await ctx.ensure("client.read")
    return await service.recent(ctx, limit)


@router.post("/clients", status_code=201, response_model=ClientDetail)
async def create_client(body: ClientCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> object:
    await ctx.ensure("client.create")
    return await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create(ctx, body))


@router.get("/clients/{client_id}", response_model=ClientDetail)
async def get_client(client_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> ClientDetail:
    await ctx.ensure("client.read")
    out = await service.get(ctx, client_id)
    set_etag(response, service.etag(out))
    return out


@router.patch("/clients/{client_id}", response_model=ClientDetail)
async def patch_client(client_id: uuid.UUID, body: ClientPatch, request: Request, response: Response,
                       ctx: ModuleContext = Depends(ctx_dep)) -> ClientDetail:
    await ctx.ensure("client.update")
    out = await service.update(ctx, client_id, body, lambda current: check_if_match(request, current))
    set_etag(response, service.etag(out))
    return out


@router.delete("/clients/{client_id}", status_code=204)
async def delete_client(client_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("client.delete")
    await service.delete(ctx, client_id)
    return Response(status_code=204)


@router.post("/clients/{client_id}/contacts", status_code=201, response_model=Contact)
async def add_contact(client_id: uuid.UUID, body: ContactIn, ctx: ModuleContext = Depends(ctx_dep)) -> Contact:
    await ctx.ensure("client.update")
    return await service.add_contact(ctx, client_id, body)


@router.patch("/clients/{client_id}/contacts/{contact_id}", response_model=Contact)
async def patch_contact(client_id: uuid.UUID, contact_id: uuid.UUID, body: ContactPatch,
                        ctx: ModuleContext = Depends(ctx_dep)) -> Contact:
    await ctx.ensure("client.update")
    return await service.update_contact(ctx, client_id, contact_id, body)


@router.delete("/clients/{client_id}/contacts/{contact_id}", status_code=204)
async def delete_contact(client_id: uuid.UUID, contact_id: uuid.UUID,
                         ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("client.update")
    await service.delete_contact(ctx, client_id, contact_id)
    return Response(status_code=204)
