"""Notes use cases: authorise → validate content → repository → events → audit."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    Conflict,
    EntitySummary,
    ModuleContext,
    NotFound,
    ValidationFailed,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
    record_redirect,
    resolve_redirect,
    unique_child_slug,
)

from . import domain, repository
from .schemas import FavouriteState, Note, NoteCreate, NotePage, NoteSummary, NoteUpdate

# Autosave sends many PATCHes; note.updated@1 is emitted at most once per save and coalesced so a
# burst of saves by the same person produces one activity entry per quiet period.
UPDATE_EVENT_QUIET = timedelta(minutes=10)


def etag(row: dict[str, Any]) -> str:
    return etag_of(row["id"], row["updated_at"])


def _summary(row: dict[str, Any]) -> NoteSummary:
    return NoteSummary(**{k: row[k] for k in NoteSummary.model_fields if k in row},
                       excerpt=domain.excerpt(row["plain_text"]))


def _note(row: dict[str, Any], redirected: bool = False) -> Note:
    return Note(**_summary(row).model_dump(), content=row["content"], redirected=redirected)


def _sanitize(content: Any) -> tuple[dict[str, Any], str]:
    try:
        return domain.sanitize_doc(content)
    except domain.UnsafeContent as exc:
        raise ValidationFailed(f"Unsupported note content: {exc}") from exc


def _tags(tags: list[str]) -> list[str]:
    try:
        return domain.clean_tags(tags)
    except ValueError as exc:
        raise ValidationFailed(str(exc)) from exc


async def _visible(ctx: ModuleContext, note_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get_note(ctx.conn, ctx.workspace.id, note_id, ctx.actor.id)
    if row is None:
        raise NotFound("Note not found")
    await ctx.ensure("note.read", project_id=row["project_id"])
    return row


async def _is_member(ctx: ModuleContext) -> bool:
    """Project guests are not workspace members; for them the visibility filter does the scoping."""
    return await repository.is_workspace_member(ctx.conn, ctx.workspace.id, ctx.actor.id)


# ------------------------------------------------------------------ queries
async def list_notes(ctx: ModuleContext, *, q: str | None, tag: str | None, project_id: uuid.UUID | None,
                     favourites: bool, limit: int | None, cursor: str | None) -> NotePage:
    # Project guests have no workspace role: the visibility filter limits them to their projects.
    if project_id is not None or await _is_member(ctx):
        await ctx.ensure("note.read", project_id=project_id)
    n = clamp_limit(limit, default=50, maximum=100)
    q = (q or "").strip() or None
    cur = decode_cursor(cursor)
    before, offset = None, 0
    if cur:
        try:
            if q:
                offset = int(cur[0])
            else:
                before = (datetime.fromisoformat(cur[0]), uuid.UUID(cur[1]))
        except (ValueError, IndexError) as exc:
            raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_notes(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, q=q,
                                       tag=tag, project_id=project_id, favourites=favourites, before=before,
                                       offset=offset, limit=n + 1)
    items = [_summary(r) for r in rows[:n]]
    nxt = None
    if len(rows) > n:
        nxt = encode_cursor(offset + n) if q else encode_cursor(items[-1].updated_at, items[-1].id)
    return NotePage(items=items, next_cursor=nxt)


async def list_tags(ctx: ModuleContext) -> list[dict[str, Any]]:
    if await _is_member(ctx):
        await ctx.ensure("note.read")
    return await repository.list_tags(ctx.conn, ctx.workspace.id, ctx.actor.id)


async def get_note(ctx: ModuleContext, note_id: uuid.UUID) -> tuple[Note, str]:
    row = await _visible(ctx, note_id)
    return _note(row), etag(row)


async def get_by_slug(ctx: ModuleContext, slug: str) -> tuple[Note, str]:
    note_id = await repository.id_by_slug(ctx.conn, ctx.workspace.id, slug)
    redirected = False
    if note_id is None:
        note_id = await resolve_redirect(ctx.conn, "note", slug, ctx.workspace.id)
        redirected = note_id is not None
    if note_id is None:
        raise NotFound("Note not found")
    row = await _visible(ctx, note_id)
    return _note(row, redirected), etag(row)


# ------------------------------------------------------------------ commands
async def create_note(ctx: ModuleContext, body: NoteCreate) -> tuple[Note, str]:
    await ctx.ensure("note.create", project_id=body.project_id)
    content, plain = _sanitize(body.content)
    title = body.title.strip()
    tags = _tags(body.tags)
    slug = await unique_child_slug(ctx.conn, "notes.notes", "workspace_id", ctx.workspace.id, title or "untitled")
    if slug in domain.RESERVED_SLUGS:
        slug = await unique_child_slug(ctx.conn, "notes.notes", "workspace_id", ctx.workspace.id, f"{slug}-note")
    note_id = await repository.insert_note(ctx.conn, workspace_id=ctx.workspace.id, project_id=body.project_id,
                                           title=title, slug=slug, content=content, plain_text=plain,
                                           actor_id=ctx.actor.id)
    if tags:
        await repository.set_tags(ctx.conn, ctx.workspace.id, note_id, tags)
    row = await _visible(ctx, note_id)
    await ctx.publish("note.created", domain.note_payload(row))
    return _note(row), etag(row)


async def update_note(ctx: ModuleContext, note_id: uuid.UUID, body: NoteUpdate,
                      check: Callable[[str], None]) -> tuple[Note, str]:
    row = await _visible(ctx, note_id)
    await ctx.ensure("note.update", project_id=row["project_id"])
    check(etag(row))
    fields = body.model_fields_set
    changes: dict[str, Any] = {}
    if "title" in fields:
        changes["title"] = (body.title or "").strip()  # renaming keeps the slug stable
    if "content" in fields:
        changes["content"], changes["plain_text"] = _sanitize(body.content)
    if "project_id" in fields and body.project_id != row["project_id"]:
        await ctx.ensure("note.create", project_id=body.project_id)
        changes["project_id"] = body.project_id
    new_slug = body.slug.strip().lower() if "slug" in fields and body.slug else None
    if new_slug and new_slug != row["slug"]:
        if not domain.valid_slug(new_slug):
            raise ValidationFailed("Slugs use lowercase letters, digits and single hyphens (max 64)")
        if await unique_child_slug(ctx.conn, "notes.notes", "workspace_id", ctx.workspace.id, new_slug,
                                   exclude_id=note_id) != new_slug:
            raise Conflict("Another note already uses this address")
        changes["slug"] = new_slug
        await record_redirect(ctx.conn, "note", note_id, row["slug"], ctx.workspace.id)
    tags_changed = False
    if "tags" in fields and body.tags is not None:
        tags = _tags(body.tags)
        tags_changed = sorted(tags) != sorted(row["tags"])
        if tags_changed:
            await repository.set_tags(ctx.conn, ctx.workspace.id, note_id, tags)
    real = {k: v for k, v in changes.items() if row.get(k) != v}
    if not real and not tags_changed:
        return _note(row), etag(row)
    await repository.update_note(ctx.conn, note_id, ctx.actor.id, real)
    fresh = await _visible(ctx, note_id)
    quiet = datetime.now(UTC) - row["updated_at"] > UPDATE_EVENT_QUIET
    if row["updated_by"] != ctx.actor.id or quiet or "slug" in real or "project_id" in real:
        await ctx.publish("note.updated", domain.note_payload(fresh) | {"changed": sorted({*real, *(["tags"] if tags_changed else [])} - {"plain_text"})})
    return _note(fresh), etag(fresh)


async def delete_note(ctx: ModuleContext, note_id: uuid.UUID) -> None:
    row = await _visible(ctx, note_id)
    await ctx.ensure("note.delete", project_id=row["project_id"])
    await repository.delete_note(ctx.conn, note_id)
    await ctx.publish("note.deleted", domain.note_payload(row))
    await ctx.audit("note.deleted", "note", note_id, {"title": row["title"], "slug": row["slug"]})


async def set_favourite(ctx: ModuleContext, note_id: uuid.UUID, on: bool) -> FavouriteState:
    await _visible(ctx, note_id)  # ensures note.read
    await repository.set_favourite(ctx.conn, ctx.workspace.id, ctx.actor.id, note_id, on)
    return FavouriteState(note_id=note_id, is_favourite=on)


# ------------------------------------------------------------------ links, search, purge
def _entity(r: dict[str, Any]) -> EntitySummary:
    return EntitySummary(type="note", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=domain.display_title(r["title"]), subtitle=domain.excerpt(r["plain_text"], 80),
                         path=domain.note_path(r["slug"]), icon="notebook")


async def resolve_notes(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                        viewer_id: uuid.UUID) -> list[EntitySummary]:
    if not ids:
        return []
    return [_entity(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_notes(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                       limit: int) -> list[EntitySummary]:
    if not q.strip() or not workspace_ids:
        return []
    return [_entity(r) for r in await repository.search(conn, workspace_ids, q.strip(), viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
