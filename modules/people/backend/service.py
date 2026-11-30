"""Use cases: authorise → validate → repository → events → audit."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    Conflict,
    EntitySummary,
    ModuleContext,
    NotFound,
    PreconditionFailed,
    ValidationFailed,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
)

from . import domain, repository
from .schemas import ImportRequest, ImportResult, Person, PersonCreate, PersonPage, PersonUpdate, RowError, TagCount


def person_etag(p: Person) -> str:
    return etag_of(p.id, p.updated_at.isoformat())


def _event_payload(person_id: uuid.UUID, values: dict[str, Any]) -> dict[str, Any]:
    return {"person_id": str(person_id), "name": values["full_name"], "email": values.get("email"),
            "company": values.get("company") or "", "path": domain.person_path(person_id)}


async def _visible(ctx: ModuleContext, person_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get(ctx.conn, ctx.workspace.id, person_id, ctx.actor.id)
    if row is None:
        raise NotFound("Person not found")
    return row


async def _validated(ctx: ModuleContext, data: dict[str, Any], *, exclude_id: uuid.UUID | None = None) -> dict[str, Any]:
    res = domain.validate_row(data)
    if res.errors:
        raise ValidationFailed(res.errors[0][1], errors=[{"loc": ["body", f], "msg": m} for f, m in res.errors])
    values = res.values
    values["linked_user_id"] = data.get("linked_user_id")
    if values["linked_user_id"] is not None and not await repository.is_workspace_member(
            ctx.conn, ctx.workspace.id, values["linked_user_id"]):
        raise ValidationFailed("The linked account must be a member of this workspace")
    if values["email"]:
        existing = await repository.find_by_email(ctx.conn, ctx.workspace.id, values["email"])
        if existing is not None and existing["id"] != exclude_id:
            raise Conflict(f"{existing['full_name']} already uses {values['email']}")
    return values


async def list_people(ctx: ModuleContext, *, q: str | None, tag: str | None, cursor: str | None,
                      limit: int | None) -> PersonPage:
    n = clamp_limit(limit, default=50, maximum=200)
    after = decode_cursor(cursor)
    try:
        after_key = (after[0], uuid.UUID(after[1])) if after else None
    except (IndexError, ValueError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_people(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id,
                                        q=(q or "").strip() or None, tag=(tag or "").strip().lower() or None,
                                        after=after_key, limit=n + 1)
    items = [Person.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(rows[n - 1]["sort_name"], rows[n - 1]["id"]) if len(rows) > n else None
    return PersonPage(items=items, next_cursor=nxt)


async def recent(ctx: ModuleContext, limit: int | None) -> list[Person]:
    rows = await repository.recent(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id,
                                   limit=clamp_limit(limit, default=8, maximum=50))
    return [Person.model_validate(r) for r in rows]


async def tags(ctx: ModuleContext) -> list[TagCount]:
    rows = await repository.tags(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id)
    return [TagCount.model_validate(r) for r in rows]


async def get_person(ctx: ModuleContext, person_id: uuid.UUID) -> Person:
    return Person.model_validate(await _visible(ctx, person_id))


async def create_person(ctx: ModuleContext, body: PersonCreate) -> Person:
    values = await _validated(ctx, body.model_dump())
    pid = await repository.insert(ctx.conn, workspace_id=ctx.workspace.id, created_by=ctx.actor.id, values=values)
    await ctx.publish("person.created", _event_payload(pid, values))
    return Person.model_validate(await _visible(ctx, pid))


async def update_person(ctx: ModuleContext, person_id: uuid.UUID, body: PersonUpdate, if_match: str | None) -> Person:
    current = Person.model_validate(await _visible(ctx, person_id))
    if if_match and if_match.strip() not in ("*", person_etag(current)):
        raise PreconditionFailed()
    changes = body.model_dump(exclude_unset=True)
    if "full_name" in changes and changes["full_name"] is None:
        raise ValidationFailed("Name is required")
    merged = {**current.model_dump(), **changes}
    values = await _validated(ctx, merged, exclude_id=person_id)
    await repository.update(ctx.conn, person_id, values)
    changed = sorted(k for k in changes if changes[k] != getattr(current, k))
    if changed:
        await ctx.publish("person.updated", {**_event_payload(person_id, values), "changed": changed})
    return Person.model_validate(await _visible(ctx, person_id))


async def delete_person(ctx: ModuleContext, person_id: uuid.UUID) -> None:
    row = await _visible(ctx, person_id)
    await repository.delete(ctx.conn, person_id)
    await ctx.audit("people.deleted", "person", person_id, {"full_name": row["full_name"]})


async def import_people(ctx: ModuleContext, body: ImportRequest) -> ImportResult:
    """Validate every row; save the good ones, report the bad ones (1-based row numbers)."""
    errors: list[RowError] = []
    good: list[tuple[int, dict[str, Any]]] = []
    for i, row in enumerate(body.rows, start=1):
        res = domain.validate_row(row)
        if res.errors:
            errors += [RowError(row=i, field=f, message=m) for f, m in res.errors]
        else:
            good.append((i, res.values))
    taken = await repository.existing_emails(ctx.conn, ctx.workspace.id,
                                             [v["email"] for _, v in good if v["email"]])
    ids: list[uuid.UUID] = []
    for i, values in good:
        email = values["email"]
        if email and email in taken:
            errors.append(RowError(row=i, field="email", message=f"{email} is already in the directory"))
            continue
        if email:
            taken.add(email)
        values["linked_user_id"] = None
        pid = await repository.insert(ctx.conn, workspace_id=ctx.workspace.id, created_by=ctx.actor.id, values=values)
        await ctx.publish("person.created", {**_event_payload(pid, values), "source": "import"})
        ids.append(pid)
    if ids:
        await ctx.audit("people.imported", "person", None, {"created": len(ids), "rejected_rows": len({e.row for e in errors})})
    errors.sort(key=lambda e: e.row)
    return ImportResult(created=len(ids), ids=ids, errors=errors)


# --------------------------------------------------------------------------- links, search, purge
def _summary(r: dict[str, Any]) -> EntitySummary:
    sub = " · ".join(x for x in (r.get("title"), r.get("company"), r.get("email")) if x)
    return EntitySummary(type="person", id=r["id"], workspace_id=r["workspace_id"], project_id=None,
                         title=r["full_name"], subtitle=sub, path=domain.person_path(r["id"]), icon="users")


async def resolve_people(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                         viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_people(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                        limit: int) -> list[EntitySummary]:
    if not q.strip():
        return []
    return [_summary(r) for r in await repository.search(conn, workspace_ids, q.strip(), viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
