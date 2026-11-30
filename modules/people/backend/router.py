from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, idempotent, module_context, set_etag

from . import service
from .schemas import ImportRequest, ImportResult, Person, PersonCreate, PersonPage, PersonUpdate, TagCount

router = APIRouter()
ctx_dep = module_context("people")


@router.get("/people", response_model=PersonPage)
async def list_people(q: str | None = Query(None, max_length=200), tag: str | None = Query(None, max_length=40),
                      cursor: str | None = None, limit: int | None = Query(None, ge=1, le=200),
                      ctx: ModuleContext = Depends(ctx_dep)) -> PersonPage:
    await ctx.ensure("person.read")
    return await service.list_people(ctx, q=q, tag=tag, cursor=cursor, limit=limit)


@router.get("/people/recent", response_model=list[Person])
async def recent(limit: int | None = Query(None, ge=1, le=50), ctx: ModuleContext = Depends(ctx_dep)) -> list[Person]:
    await ctx.ensure("person.read")
    return await service.recent(ctx, limit)


@router.get("/people/tags", response_model=list[TagCount])
async def tags(ctx: ModuleContext = Depends(ctx_dep)) -> list[TagCount]:
    await ctx.ensure("person.read")
    return await service.tags(ctx)


@router.post("/people", status_code=201, response_model=Person)
async def create(body: PersonCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Person:
    await ctx.ensure("person.create")
    result = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_person(ctx, body))
    return Person.model_validate(result)


@router.post("/people/import", response_model=ImportResult)
async def import_people(body: ImportRequest, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> ImportResult:
    await ctx.ensure("person.create")
    result = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.import_people(ctx, body),
                              status_code=200)
    return ImportResult.model_validate(result)


@router.get("/people/{person_id}", response_model=Person)
async def get_person(person_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Person:
    await ctx.ensure("person.read")
    person = await service.get_person(ctx, person_id)
    set_etag(response, service.person_etag(person))
    return person


@router.patch("/people/{person_id}", response_model=Person)
async def update(person_id: uuid.UUID, body: PersonUpdate, request: Request, response: Response,
                 ctx: ModuleContext = Depends(ctx_dep)) -> Person:
    await ctx.ensure("person.update")
    person = await service.update_person(ctx, person_id, body, request.headers.get("if-match"))
    set_etag(response, service.person_etag(person))
    return person


@router.delete("/people/{person_id}", status_code=204)
async def delete(person_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("person.delete")
    await service.delete_person(ctx, person_id)
    return Response(status_code=204)
