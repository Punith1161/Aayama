from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query

from aayama_api.sdk import ModuleContext, module_context

from . import service
from .schemas import EntryPage

router = APIRouter()
ctx_dep = module_context("timeline")


@router.get("/timeline", response_model=EntryPage)
async def list_timeline(
    limit: int | None = Query(None, ge=1, le=100), cursor: str | None = None, entity_type: str | None = None,
    entity_id: uuid.UUID | None = None, project_id: uuid.UUID | None = None,
    ctx: ModuleContext = Depends(ctx_dep),
) -> EntryPage:
    return await service.list_entries(ctx, limit=limit, cursor=cursor, entity_type=entity_type,
                                      entity_id=entity_id, project_id=project_id)
