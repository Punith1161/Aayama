"""Use cases: authorise → repository → events → audit."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    DomainError,
    EntitySummary,
    ModuleContext,
    NotFound,
    PreconditionFailed,
    ValidationFailed,
    check_if_match,
    clamp_limit,
    decode_cursor,
    encode_cursor,
)

from . import domain, repository
from .schemas import Board, BoardCreate, BoardPage, BoardPatch, BoardSummary, SaveResult, SnapshotPut


class PayloadTooLarge(DomainError):
    status, code, title = 413, "payload-too-large", "This board is too large to save"


def _payload(row: dict[str, Any]) -> dict[str, Any]:
    return {"whiteboard_id": str(row["id"]), "title": row["title"],
            "project_id": str(row["project_id"]) if row["project_id"] else None, "path": f"whiteboards/{row['id']}"}


async def _load(ctx: ModuleContext, board_id: uuid.UUID, *, for_update: bool = False) -> dict[str, Any]:
    row = await repository.get_board(ctx.conn, workspace_id=ctx.workspace.id, board_id=board_id,
                                     viewer_id=ctx.actor.id, for_update=for_update)
    if row is None:
        raise NotFound("Whiteboard not found")
    return row


async def _check_project(ctx: ModuleContext, project_id: uuid.UUID | None) -> None:
    if project_id is not None and not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, project_id):
        raise ValidationFailed("Project not found in this workspace")


async def list_boards(ctx: ModuleContext, *, limit: int | None, cursor: str | None, project_id: uuid.UUID | None,
                      q: str | None) -> BoardPage:
    await ctx.ensure("whiteboard.read", project_id=project_id)
    n = clamp_limit(limit, default=30, maximum=100)
    before = decode_cursor(cursor)
    try:
        bound = (datetime.fromisoformat(before[0]), uuid.UUID(before[1])) if before else None
    except (ValueError, IndexError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_boards(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, limit=n + 1,
                                        before=bound, project_id=project_id, q=(q or "").strip() or None)
    items = [BoardSummary.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(items[-1].updated_at, items[-1].id) if len(rows) > n else None
    return BoardPage(items=items, next_cursor=nxt)


async def get_board(ctx: ModuleContext, board_id: uuid.UUID) -> Board:
    row = await _load(ctx, board_id)
    await ctx.ensure("whiteboard.read", project_id=row["project_id"])
    return Board.model_validate(row)


async def create_board(ctx: ModuleContext, body: BoardCreate) -> Board:
    await ctx.ensure("whiteboard.create", project_id=body.project_id)
    await _check_project(ctx, body.project_id)
    bid = await repository.insert_board(ctx.conn, workspace_id=ctx.workspace.id, project_id=body.project_id,
                                        title=body.title.strip(), snapshot={}, actor_id=ctx.actor.id)
    board = await get_board(ctx, bid)
    await ctx.publish("whiteboard.created", _payload(board.model_dump()))
    return board


async def update_board(ctx: ModuleContext, board_id: uuid.UUID, body: BoardPatch) -> Board:
    row = await _load(ctx, board_id)
    await ctx.ensure("whiteboard.update", project_id=row["project_id"])
    fields = body.model_dump(exclude_unset=True)
    if "title" in fields:
        if fields["title"] is None:
            raise ValidationFailed("title cannot be null")
        fields["title"] = fields["title"].strip()
    if "project_id" in fields and fields["project_id"] != row["project_id"]:
        await ctx.ensure("whiteboard.update", project_id=fields["project_id"])
        await _check_project(ctx, fields["project_id"])
    if fields:
        await repository.update_meta(ctx.conn, workspace_id=ctx.workspace.id, board_id=board_id, fields=fields,
                                     actor_id=ctx.actor.id)
    return await get_board(ctx, board_id)


async def save_snapshot(ctx: ModuleContext, board_id: uuid.UUID, body: SnapshotPut, request: Request) -> SaveResult:
    row = await _load(ctx, board_id, for_update=True)
    await ctx.ensure("whiteboard.update", project_id=row["project_id"])
    check_if_match(request, domain.revision_etag(row["revision"]), required=True)
    problem = domain.snapshot_problem(body.snapshot)
    if problem:
        raise ValidationFailed(problem)
    size = domain.snapshot_size(body.snapshot)
    if size > domain.MAX_SNAPSHOT_BYTES:
        raise PayloadTooLarge(f"Board snapshot is {size // 1024} KB; the limit is "
                              f"{domain.MAX_SNAPSHOT_BYTES // (1024 * 1024)} MB")
    if body.thumbnail_svg is not None and (len(body.thumbnail_svg.encode()) > domain.MAX_THUMBNAIL_BYTES
                                           or not domain.thumbnail_ok(body.thumbnail_svg)):
        raise ValidationFailed("thumbnail_svg must be an SVG document under 512 KB")
    emit = domain.should_emit_update(row["last_event_at"], datetime.now(UTC))
    rev = await repository.save_snapshot(
        ctx.conn, workspace_id=ctx.workspace.id, board_id=board_id, expected=row["revision"], snapshot=body.snapshot,
        thumbnail_svg=body.thumbnail_svg, set_thumbnail="thumbnail_svg" in body.model_fields_set,
        actor_id=ctx.actor.id, touch_event=emit,
    )
    if rev is None:
        raise PreconditionFailed("This board changed elsewhere — reload to get the latest version")
    if emit:
        await ctx.publish("whiteboard.updated", _payload(row))
    return SaveResult(revision=rev)


async def delete_board(ctx: ModuleContext, board_id: uuid.UUID) -> None:
    row = await _load(ctx, board_id)
    await ctx.ensure("whiteboard.delete", project_id=row["project_id"])
    await repository.delete_board(ctx.conn, workspace_id=ctx.workspace.id, board_id=board_id)
    await ctx.publish("whiteboard.deleted", _payload(row))
    await ctx.audit("whiteboard.deleted", "whiteboard", board_id, {"title": row["title"]})


def _summary(r: dict[str, Any]) -> EntitySummary:
    return EntitySummary(type="whiteboard", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=r["title"], subtitle="Whiteboard", path=f"whiteboards/{r['id']}", icon="pen-tool")


async def resolve_boards(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                         viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_boards(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                        limit: int) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.search(conn, workspace_ids, q, viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
