from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, check_if_match, idempotent, module_context, set_etag

from . import service
from .schemas import (
    ActionItem,
    ActionItemCreate,
    AttendeeIn,
    AttendeeResponseUpdate,
    EventCreate,
    EventDetail,
    EventPage,
    EventUpdate,
)

router = APIRouter()
# Every handler authorises through the service, which calls ctx.ensure(...) with the event's project
# before reading or writing (project guests have no workspace role, so a workspace-level check here
# would hide their project's events).
ctx_dep = module_context("calendar")


@router.get("/calendar/events", response_model=EventPage)
async def list_events(
    start: datetime | None = None, end: datetime | None = None, project_id: uuid.UUID | None = None,
    kind: Literal["event", "meeting"] | None = None, mine: bool = False,
    limit: int | None = Query(None, ge=1, le=500), cursor: str | None = None,
    ctx: ModuleContext = Depends(ctx_dep),
) -> EventPage:
    return await service.list_events(ctx, start=start, end=end, project_id=project_id, kind=kind, mine=mine,
                                     limit=limit, cursor=cursor)


@router.post("/calendar/events", status_code=201)
async def create_event(body: EventCreate, request: Request, response: Response,
                       ctx: ModuleContext = Depends(ctx_dep)) -> Any:
    await ctx.ensure("event.create", project_id=body.project_id)

    async def produce() -> dict[str, Any]:
        detail, tag = await service.create_event(ctx, body)
        response.headers["ETag"] = tag
        return detail.model_dump(mode="json")

    return await idempotent(ctx.conn, request, ctx.actor.id, body, produce)


# Declared before /{event_id} so ".ics" is not parsed as part of the id.
@router.get("/calendar/events/{event_id}.ics")
async def export_ics(event_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    body = await service.export_ics(ctx, event_id)
    return Response(content=body, media_type="text/calendar; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="event-{event_id}.ics"'})


@router.get("/calendar/events/{event_id}", response_model=EventDetail)
async def get_event(event_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> EventDetail:
    detail, tag = await service.get_event(ctx, event_id)
    set_etag(response, tag)
    return detail


@router.patch("/calendar/events/{event_id}", response_model=EventDetail)
async def update_event(event_id: uuid.UUID, body: EventUpdate, request: Request, response: Response,
                       ctx: ModuleContext = Depends(ctx_dep)) -> EventDetail:
    detail, tag = await service.update_event(ctx, event_id, body, lambda current: check_if_match(request, current))
    set_etag(response, tag)
    return detail


@router.delete("/calendar/events/{event_id}", status_code=204)
async def delete_event(event_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_event(ctx, event_id)
    return Response(status_code=204)


@router.post("/calendar/events/{event_id}/attendees", status_code=201, response_model=EventDetail)
async def add_attendees(event_id: uuid.UUID, body: list[AttendeeIn],
                        ctx: ModuleContext = Depends(ctx_dep)) -> EventDetail:
    return await service.add_attendees(ctx, event_id, body)


@router.patch("/calendar/events/{event_id}/attendees/{attendee_id}", response_model=EventDetail)
async def set_response(event_id: uuid.UUID, attendee_id: uuid.UUID, body: AttendeeResponseUpdate,
                       ctx: ModuleContext = Depends(ctx_dep)) -> EventDetail:
    return await service.set_response(ctx, event_id, attendee_id, body.response)


@router.delete("/calendar/events/{event_id}/attendees/{attendee_id}", status_code=204)
async def remove_attendee(event_id: uuid.UUID, attendee_id: uuid.UUID,
                          ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.remove_attendee(ctx, event_id, attendee_id)
    return Response(status_code=204)


@router.post("/calendar/events/{event_id}/action-items", status_code=201, response_model=ActionItem)
async def add_action_item(event_id: uuid.UUID, body: ActionItemCreate, request: Request,
                          ctx: ModuleContext = Depends(ctx_dep)) -> Any:

    async def produce() -> dict[str, Any]:
        return (await service.add_action_item(ctx, event_id, body)).model_dump(mode="json")

    return await idempotent(ctx.conn, request, ctx.actor.id, body, produce)


@router.delete("/calendar/events/{event_id}/action-items/{item_id}", status_code=204)
async def delete_action_item(event_id: uuid.UUID, item_id: uuid.UUID,
                             ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_action_item(ctx, event_id, item_id)
    return Response(status_code=204)
