"""HTTP only. Authorisation (ctx.ensure) happens in the service for every route."""

from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, idempotent, module_context, set_etag

from . import service
from .schemas import (
    BlockerCreate,
    BlockerList,
    BlockerOut,
    BlockerPatch,
    DiaryCreate,
    DiaryDay,
    DiaryEntryOut,
    DiaryPage,
    DiaryPatch,
    DiarySummary,
    ProjectTotals,
    WorklogCreate,
    WorklogOut,
    WorklogPage,
    WorklogPatch,
)

router = APIRouter()
ctx_dep = module_context("worklogs")


@router.get("/worklogs", response_model=WorklogPage)
async def list_worklogs(
    user: str | None = None, project_id: uuid.UUID | None = None, task_id: uuid.UUID | None = None,
    date_from: date | None = Query(None, alias="from"), date_to: date | None = Query(None, alias="to"),
    cursor: str | None = None, limit: int | None = Query(None, ge=1, le=500), ctx: ModuleContext = Depends(ctx_dep),
) -> WorklogPage:
    return await service.list_logs(ctx, user=user, project_id=project_id, task_id=task_id, date_from=date_from,
                                   date_to=date_to, cursor=cursor, limit=limit)


@router.post("/worklogs", status_code=201, response_model=WorklogOut)
async def create_worklog(body: WorklogCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> WorklogOut:
    out = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_log(ctx, body))
    return WorklogOut.model_validate(out)


@router.get("/worklogs/{worklog_id}", response_model=WorklogOut)
async def get_worklog(worklog_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> WorklogOut:
    out, tag = await service.get_log(ctx, worklog_id)
    set_etag(response, tag)
    return out


@router.patch("/worklogs/{worklog_id}", response_model=WorklogOut)
async def update_worklog(worklog_id: uuid.UUID, body: WorklogPatch, request: Request, response: Response,
                         ctx: ModuleContext = Depends(ctx_dep)) -> WorklogOut:
    out, tag = await service.update_log(ctx, worklog_id, body, request)
    set_etag(response, tag)
    return out


@router.delete("/worklogs/{worklog_id}", status_code=204)
async def delete_worklog(worklog_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_log(ctx, worklog_id)
    return Response(status_code=204)


@router.get("/worklog-totals", response_model=ProjectTotals)
async def project_totals(project_id: uuid.UUID, date_from: date | None = Query(None, alias="from"),
                         date_to: date | None = Query(None, alias="to"),
                         ctx: ModuleContext = Depends(ctx_dep)) -> ProjectTotals:
    return await service.project_totals(ctx, project_id, date_from, date_to)


# --- Work log (diary) -------------------------------------------------------------------------------

@router.get("/diary-entries", response_model=DiaryPage)
async def list_diary(
    user: str | None = None, project_id: uuid.UUID | None = None, task_id: uuid.UUID | None = None,
    date_from: date | None = Query(None, alias="from"), date_to: date | None = Query(None, alias="to"),
    cursor: str | None = None, limit: int | None = Query(None, ge=1, le=500), ctx: ModuleContext = Depends(ctx_dep),
) -> DiaryPage:
    return await service.list_diary(ctx, user=user, project_id=project_id, task_id=task_id, date_from=date_from,
                                    date_to=date_to, cursor=cursor, limit=limit)


@router.post("/diary-entries", status_code=201, response_model=DiaryEntryOut)
async def create_diary(body: DiaryCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> DiaryEntryOut:
    out = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_diary(ctx, body))
    return DiaryEntryOut.model_validate(out)


@router.get("/diary-entries/{entry_id}", response_model=DiaryEntryOut)
async def get_diary(entry_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> DiaryEntryOut:
    out, tag = await service.get_diary(ctx, entry_id)
    set_etag(response, tag)
    return out


@router.patch("/diary-entries/{entry_id}", response_model=DiaryEntryOut)
async def update_diary(entry_id: uuid.UUID, body: DiaryPatch, request: Request, response: Response,
                       ctx: ModuleContext = Depends(ctx_dep)) -> DiaryEntryOut:
    out, tag = await service.update_diary(ctx, entry_id, body, request)
    set_etag(response, tag)
    return out


@router.delete("/diary-entries/{entry_id}", status_code=204)
async def delete_diary(entry_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_diary(ctx, entry_id)
    return Response(status_code=204)


@router.get("/diary-summary", response_model=DiarySummary)
async def diary_summary(
    date_from: date = Query(alias="from"), date_to: date = Query(alias="to"), user: str | None = None,
    project_id: uuid.UUID | None = None, ctx: ModuleContext = Depends(ctx_dep),
) -> DiarySummary:
    return await service.diary_summary(ctx, user=user, project_id=project_id, date_from=date_from, date_to=date_to)


@router.get("/diary-days/{day}", response_model=DiaryDay)
async def diary_day(day: date, ctx: ModuleContext = Depends(ctx_dep)) -> DiaryDay:
    return await service.diary_day(ctx, day)


# --- Project blockers -------------------------------------------------------------------------------

@router.get("/blockers", response_model=BlockerList)
async def list_blockers(project_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> BlockerList:
    return await service.list_blockers(ctx, project_id)


@router.post("/blockers", status_code=201, response_model=BlockerOut)
async def create_blocker(body: BlockerCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> BlockerOut:
    out = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_blocker(ctx, body))
    return BlockerOut.model_validate(out)


@router.get("/blockers/{blocker_id}", response_model=BlockerOut)
async def get_blocker(blocker_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> BlockerOut:
    out, tag = await service.get_blocker(ctx, blocker_id)
    set_etag(response, tag)
    return out


@router.patch("/blockers/{blocker_id}", response_model=BlockerOut)
async def update_blocker(blocker_id: uuid.UUID, body: BlockerPatch, request: Request, response: Response,
                         ctx: ModuleContext = Depends(ctx_dep)) -> BlockerOut:
    out, tag = await service.update_blocker(ctx, blocker_id, body, request)
    set_etag(response, tag)
    return out


@router.delete("/blockers/{blocker_id}", status_code=204)
async def delete_blocker(blocker_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_blocker(ctx, blocker_id)
    return Response(status_code=204)
