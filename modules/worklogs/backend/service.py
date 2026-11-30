"""Use cases. Task data is only ever read through the Tasks port (`ctx.port("tasks")`)."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    Forbidden,
    ModuleContext,
    NotFound,
    ValidationFailed,
    check_if_match,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
)

from . import domain, repository
from .schemas import MemberTotal, ProjectTotals, WorklogCreate, WorklogOut, WorklogPage, WorklogPatch


def etag(row: dict[str, Any]) -> str:
    return etag_of(row["id"], row["updated_at"].isoformat())


async def _ensure_read_scope(ctx: ModuleContext, project_id: uuid.UUID | None) -> None:
    """Members need worklog.read; project guests (no workspace role) are narrowed by core.can_read_entity."""
    if project_id is not None or await ctx.can("worklog.read"):
        await ctx.ensure("worklog.read", project_id=project_id)


async def _task(ctx: ModuleContext, task_id: uuid.UUID) -> dict[str, Any]:
    port = ctx.port("tasks")
    if port is None:  # pragma: no cover - worklogs requires tasks
        raise ValidationFailed("The Tasks module is not available")
    task: dict[str, Any] | None = await port.get_task(ctx.conn, ctx.workspace.id, task_id, ctx.actor.id)
    if task is None:
        raise ValidationFailed("Task not found or not visible to you")
    return task


async def _resolve_scope(ctx: ModuleContext, task_id: uuid.UUID | None,
                         project_id: uuid.UUID | None) -> tuple[uuid.UUID | None, str | None]:
    """(project_id, task_title). A task's project wins; a conflicting explicit project is rejected."""
    if task_id is not None:
        task = await _task(ctx, task_id)
        if project_id is not None and task["project_id"] != project_id:
            raise ValidationFailed("project_id does not match the task's project")
        return task["project_id"], task["title"]
    if project_id is not None and not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, project_id):
        raise NotFound("Project not found")
    return project_id, None


async def _titles(ctx: ModuleContext, rows: list[dict[str, Any]]) -> dict[uuid.UUID, str]:
    port = ctx.port("tasks")
    out: dict[uuid.UUID, str] = {}
    for tid in {r["task_id"] for r in rows if r["task_id"]}:
        t = await port.get_task(ctx.conn, ctx.workspace.id, tid, ctx.actor.id) if port else None
        if t:
            out[tid] = t["title"]
    return out


def _out(row: dict[str, Any], titles: dict[uuid.UUID, str]) -> WorklogOut:
    return WorklogOut.model_validate({**row, "task_title": titles.get(row["task_id"]) if row["task_id"] else None})


async def _load(ctx: ModuleContext, worklog_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get(ctx.conn, ctx.workspace.id, worklog_id, ctx.actor.id)
    if row is None:
        raise NotFound("Worklog not found")
    return row


async def _ensure_can_modify(ctx: ModuleContext, row: dict[str, Any], capability: str) -> None:
    """Own logs: always editable while you can see their scope. Others': `capability` (lead / manager)."""
    if row["user_id"] == ctx.actor.id:
        await ctx.ensure("worklog.read", project_id=row["project_id"])
        if ctx.workspace.archived:
            raise Forbidden("This workspace is archived")
    else:
        await ctx.ensure(capability, project_id=row["project_id"])


async def list_logs(ctx: ModuleContext, *, user: str | None, project_id: uuid.UUID | None,
                    task_id: uuid.UUID | None, date_from: date | None, date_to: date | None, cursor: str | None,
                    limit: int | None) -> WorklogPage:
    await _ensure_read_scope(ctx, project_id)
    user_id: uuid.UUID | None = None
    if user == "me":
        user_id = ctx.actor.id
    elif user and user != "all":
        try:
            user_id = uuid.UUID(user)
        except ValueError as exc:
            raise ValidationFailed("user must be 'me', 'all' or a user id") from exc
    n = clamp_limit(limit, default=100, maximum=500)
    after = None
    raw = decode_cursor(cursor)
    if raw:
        try:
            after = (date.fromisoformat(raw[0]), uuid.UUID(raw[1]))
        except (ValueError, IndexError) as exc:
            raise ValidationFailed("Invalid cursor") from exc
    filters: dict[str, Any] = {"user_id": user_id, "project_id": project_id, "task_id": task_id,
                               "date_from": date_from, "date_to": date_to}
    rows = await repository.list_logs(ctx.conn, ctx.workspace.id, ctx.actor.id, after=after, limit=n + 1, **filters)
    titles = await _titles(ctx, rows[:n])
    items = [_out(r, titles) for r in rows[:n]]
    nxt = encode_cursor(items[-1].work_date.isoformat(), items[-1].id) if len(rows) > n else None
    total = await repository.sum_minutes(ctx.conn, ctx.workspace.id, ctx.actor.id, **filters)
    return WorklogPage(items=items, next_cursor=nxt, total_minutes=total)


async def get_log(ctx: ModuleContext, worklog_id: uuid.UUID) -> tuple[WorklogOut, str]:
    row = await _load(ctx, worklog_id)
    await ctx.ensure("worklog.read", project_id=row["project_id"])
    return _out(row, await _titles(ctx, [row])), etag(row)


async def create_log(ctx: ModuleContext, body: WorklogCreate) -> WorklogOut:
    project_id, task_title = await _resolve_scope(ctx, body.task_id, body.project_id)
    await ctx.ensure("worklog.create", project_id=project_id)
    wid = await repository.insert(ctx.conn, workspace_id=ctx.workspace.id, user_id=ctx.actor.id, task_id=body.task_id,
                                  project_id=project_id, work_date=body.work_date, minutes=body.minutes,
                                  note=body.note.strip(), billable=body.billable, created_by=ctx.actor.id)
    row = await _load(ctx, wid)
    await ctx.publish("worklog.logged", {
        "worklog_id": str(wid), "title": domain.log_title(body.minutes, task_title, body.note),
        "project_id": str(project_id) if project_id else None, "path": domain.timesheet_path(body.work_date),
        "user_id": str(ctx.actor.id), "task_id": str(body.task_id) if body.task_id else None,
        "minutes": body.minutes, "billable": body.billable, "work_date": body.work_date.isoformat(),
    })
    return _out(row, {body.task_id: task_title} if body.task_id and task_title else {})


async def update_log(ctx: ModuleContext, worklog_id: uuid.UUID, body: WorklogPatch,
                     request: Request) -> tuple[WorklogOut, str]:
    row = await _load(ctx, worklog_id)
    await _ensure_can_modify(ctx, row, "worklog.update")
    check_if_match(request, etag(row))
    sent = body.model_fields_set
    fields: dict[str, Any] = {k: getattr(body, k) for k in ("work_date", "minutes", "note", "billable") if k in sent}
    for k in ("work_date", "minutes", "note", "billable"):
        if k in fields and fields[k] is None:
            raise ValidationFailed(f"{k} cannot be null")
    if "task_id" in sent or "project_id" in sent:
        task_id = body.task_id if "task_id" in sent else row["task_id"]
        explicit = body.project_id if "project_id" in sent else (None if task_id else row["project_id"])
        project_id, _ = await _resolve_scope(ctx, task_id, explicit)
        if project_id != row["project_id"]:
            await ctx.ensure("worklog.create", project_id=project_id)
        fields.update(task_id=task_id, project_id=project_id)
    await repository.update(ctx.conn, worklog_id, fields)
    new = await _load(ctx, worklog_id)
    if row["user_id"] != ctx.actor.id:
        await ctx.audit("worklog.updated", "worklog", worklog_id, {"owner_id": str(row["user_id"]),
                                                                    "fields": sorted(fields)})
    return _out(new, await _titles(ctx, [new])), etag(new)


async def delete_log(ctx: ModuleContext, worklog_id: uuid.UUID) -> None:
    row = await _load(ctx, worklog_id)
    await _ensure_can_modify(ctx, row, "worklog.delete")
    await repository.delete(ctx.conn, worklog_id)
    await ctx.audit("worklog.deleted", "worklog", worklog_id, {
        "owner_id": str(row["user_id"]), "minutes": row["minutes"], "work_date": row["work_date"].isoformat(),
        "project_id": str(row["project_id"]) if row["project_id"] else None,
    })


async def project_totals(ctx: ModuleContext, project_id: uuid.UUID, date_from: date | None,
                         date_to: date | None) -> ProjectTotals:
    await ctx.ensure("worklog.read", project_id=project_id)
    members = [MemberTotal.model_validate(r)
               for r in await repository.member_totals(ctx.conn, ctx.workspace.id, project_id, date_from, date_to)]
    return ProjectTotals(project_id=project_id, minutes=sum(m.minutes for m in members),
                         billable_minutes=sum(m.billable_minutes for m in members), members=members)


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor_id: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
