"""Calendar use cases: authorise → repository → events → audit (one transaction per request)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    EntitySummary,
    ModuleContext,
    NotFound,
    ValidationFailed,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
)

from . import domain, repository
from .schemas import (
    ActionItem,
    ActionItemCreate,
    Attendee,
    AttendeeIn,
    Event,
    EventCreate,
    EventDetail,
    EventPage,
    EventUpdate,
)


def etag(row: dict[str, Any]) -> str:
    return etag_of(row["id"], row["updated_at"])


async def _is_project_guest(ctx: ModuleContext) -> bool:
    """Project guests have no workspace role; the visibility filter limits them to their projects."""
    return not await repository.is_invitable(ctx.conn, ctx.workspace.id, None, ctx.actor.id)


async def _visible(ctx: ModuleContext, event_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get_event(ctx.conn, ctx.workspace.id, event_id, ctx.actor.id)
    if row is None:
        raise NotFound("Event not found")
    await ctx.ensure("event.read", project_id=row["project_id"])
    return row


async def _for_write(ctx: ModuleContext, event_id: uuid.UUID, capability: str) -> dict[str, Any]:
    row = await _visible(ctx, event_id)
    await ctx.ensure(capability, project_id=row["project_id"])
    return row


async def _detail(ctx: ModuleContext, row: dict[str, Any]) -> EventDetail:
    attendees = await repository.list_attendees(ctx.conn, row["id"])
    items = await repository.list_action_items(ctx.conn, row["id"])
    return EventDetail(**Event.model_validate(row | {"etag": etag(row)}).model_dump(),
                       attendees=[Attendee.model_validate(a) for a in attendees],
                       action_items=[ActionItem.model_validate(i) for i in items])


async def _add_attendees(ctx: ModuleContext, event_id: uuid.UUID, project_id: uuid.UUID | None,
                         attendees: list[AttendeeIn]) -> int:
    added = 0
    for a in attendees:
        if a.user_id is not None and not await repository.is_invitable(ctx.conn, ctx.workspace.id, project_id,
                                                                       a.user_id):
            raise ValidationFailed("Attendees must be members of this workspace (or of the event's project)")
        if await repository.add_attendee(ctx.conn, workspace_id=ctx.workspace.id, event_id=event_id,
                                         user_id=a.user_id, email=a.email,
                                         response="accepted" if a.user_id == ctx.actor.id else "pending"):
            added += 1
    return added


# ------------------------------------------------------------------ queries
async def list_events(ctx: ModuleContext, *, start: datetime | None, end: datetime | None,
                      project_id: uuid.UUID | None, kind: str | None, mine: bool, limit: int | None,
                      cursor: str | None) -> EventPage:
    if project_id is not None or await ctx.can("event.read") or not await _is_project_guest(ctx):
        await ctx.ensure("event.read", project_id=project_id)
    if start is not None and end is not None:
        try:
            domain.check_range(start, end)
        except domain.TimeRangeError as exc:
            raise ValidationFailed(str(exc)) from exc
    n = clamp_limit(limit, default=200, maximum=500)
    after = decode_cursor(cursor)
    rows = await repository.list_events(
        ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, start=start, end=end,
        project_id=project_id, kind=kind, mine=mine, limit=n + 1,
        after=(datetime.fromisoformat(after[0]), uuid.UUID(after[1])) if after else None,
    )
    items = [Event.model_validate(r | {"etag": etag(r)}) for r in rows[:n]]
    nxt = encode_cursor(items[-1].starts_at, items[-1].id) if len(rows) > n else None
    return EventPage(items=items, next_cursor=nxt)


async def get_event(ctx: ModuleContext, event_id: uuid.UUID) -> tuple[EventDetail, str]:
    row = await _visible(ctx, event_id)
    return await _detail(ctx, row), etag(row)


async def export_ics(ctx: ModuleContext, event_id: uuid.UUID) -> str:
    row = await _visible(ctx, event_id)
    attendees = await repository.list_attendees(ctx.conn, event_id)
    return domain.render_ics(row, attendees)


# ------------------------------------------------------------------ commands
async def create_event(ctx: ModuleContext, body: EventCreate) -> tuple[EventDetail, str]:
    await ctx.ensure("event.create", project_id=body.project_id)
    try:
        ends_at = domain.resolve_end(body.starts_at, body.ends_at, body.all_day)
    except domain.TimeRangeError as exc:
        raise ValidationFailed(str(exc)) from exc
    values = body.model_dump(exclude={"attendees"}) | {"ends_at": ends_at}
    event_id = await repository.insert_event(ctx.conn, workspace_id=ctx.workspace.id, created_by=ctx.actor.id,
                                             values=values)
    await _add_attendees(ctx, event_id, body.project_id, body.attendees)
    row = await _visible(ctx, event_id)
    await ctx.publish("event.created", domain.event_payload(row))
    return await _detail(ctx, row), etag(row)


async def update_event(ctx: ModuleContext, event_id: uuid.UUID, body: EventUpdate,
                       check: Any) -> tuple[EventDetail, str]:
    """`check(current_etag)` raises 412 when the client's If-Match is stale."""
    row = await _for_write(ctx, event_id, "event.update")
    check(etag(row))
    changes = body.model_dump(exclude_unset=True)
    for required in ("title", "kind", "starts_at", "all_day"):
        if required in changes and changes[required] is None:
            raise ValidationFailed(f"{required} cannot be null")
    if "title" in changes:
        changes["title"] = changes["title"].strip()
        if not changes["title"]:
            raise ValidationFailed("title is required")
    for text_field in ("description", "agenda", "location"):
        if text_field in changes and changes[text_field] is None:
            changes[text_field] = ""
    if "project_id" in changes and changes["project_id"] != row["project_id"]:
        # Moving an event needs create rights where it lands.
        await ctx.ensure("event.create", project_id=changes["project_id"])
    if {"starts_at", "ends_at", "all_day"} & changes.keys():
        starts = changes.get("starts_at", row["starts_at"])
        if "ends_at" in changes:
            ends = changes["ends_at"]
        elif "starts_at" in changes:
            ends = starts + (row["ends_at"] - row["starts_at"])  # moving keeps the duration
        else:
            ends = row["ends_at"]
        try:
            changes["ends_at"] = domain.resolve_end(starts, ends, changes.get("all_day", row["all_day"]))
        except domain.TimeRangeError as exc:
            raise ValidationFailed(str(exc)) from exc
    await repository.update_event(ctx.conn, event_id, changes)
    fresh = await _visible(ctx, event_id)
    if changes:
        await ctx.publish("event.updated", domain.event_payload(fresh) | {"changed": sorted(changes)})
    return await _detail(ctx, fresh), etag(fresh)


async def delete_event(ctx: ModuleContext, event_id: uuid.UUID) -> None:
    row = await _for_write(ctx, event_id, "event.delete")
    await repository.delete_event(ctx.conn, event_id)
    await ctx.publish("event.deleted", domain.event_payload(row))
    await ctx.audit("event.deleted", "event", event_id, {"title": row["title"], "kind": row["kind"]})


async def add_attendees(ctx: ModuleContext, event_id: uuid.UUID, attendees: list[AttendeeIn]) -> EventDetail:
    row = await _for_write(ctx, event_id, "event.update")
    await _add_attendees(ctx, event_id, row["project_id"], attendees)
    return await _detail(ctx, row)


async def set_response(ctx: ModuleContext, event_id: uuid.UUID, attendee_id: uuid.UUID, response: str) -> EventDetail:
    """Attendees answer for themselves; anyone else needs event.update."""
    row = await _visible(ctx, event_id)
    att = await repository.get_attendee(ctx.conn, event_id, attendee_id)
    if att is None:
        raise NotFound("Attendee not found")
    if att["user_id"] != ctx.actor.id:
        await ctx.ensure("event.update", project_id=row["project_id"])
    await repository.set_response(ctx.conn, attendee_id, response)
    return await _detail(ctx, row)


async def remove_attendee(ctx: ModuleContext, event_id: uuid.UUID, attendee_id: uuid.UUID) -> None:
    row = await _visible(ctx, event_id)
    att = await repository.get_attendee(ctx.conn, event_id, attendee_id)
    if att is None:
        raise NotFound("Attendee not found")
    if att["user_id"] != ctx.actor.id:  # anyone may leave an event they were invited to
        await ctx.ensure("event.update", project_id=row["project_id"])
    await repository.remove_attendee(ctx.conn, attendee_id)


async def add_action_item(ctx: ModuleContext, event_id: uuid.UUID, body: ActionItemCreate) -> ActionItem:
    row = await _for_write(ctx, event_id, "event.update")
    if row["kind"] != "meeting":
        raise ValidationFailed("Action items belong to meetings; change the event kind to meeting first")
    if body.assignee_id is not None and not await repository.is_invitable(ctx.conn, ctx.workspace.id,
                                                                          row["project_id"], body.assignee_id):
        raise ValidationFailed("The assignee must be able to see this meeting")
    item = await repository.insert_action_item(
        ctx.conn, workspace_id=ctx.workspace.id, event_id=event_id, title=body.title, assignee_id=body.assignee_id,
        due_date=body.due_date, created_by=ctx.actor.id,
    )
    await ctx.publish("meeting.action_item_created", domain.action_item_payload(item, row))
    items = await repository.list_action_items(ctx.conn, event_id)
    return ActionItem.model_validate(next(i for i in items if i["id"] == item["id"]))


async def delete_action_item(ctx: ModuleContext, event_id: uuid.UUID, item_id: uuid.UUID) -> None:
    await _for_write(ctx, event_id, "event.update")
    item = await repository.get_action_item(ctx.conn, event_id, item_id)
    if item is None:
        raise NotFound("Action item not found")
    await repository.delete_action_item(ctx.conn, item_id)


# ------------------------------------------------------------------ links, search, purge
def _summary(r: dict[str, Any]) -> EntitySummary:
    when = r["starts_at"].strftime("%a %d %b %Y") if r["all_day"] else r["starts_at"].strftime("%a %d %b %Y %H:%M UTC")
    return EntitySummary(type="event", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=r["title"], subtitle=("Meeting · " if r["kind"] == "meeting" else "") + when,
                         path=domain.event_path(r["id"]), icon="calendar", status=r["kind"])


async def resolve_events(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                         viewer_id: uuid.UUID) -> list[EntitySummary]:
    if not ids:
        return []
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_events(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                        limit: int) -> list[EntitySummary]:
    if not q.strip() or not workspace_ids:
        return []
    return [_summary(r) for r in await repository.search(conn, workspace_ids, q.strip(), viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
