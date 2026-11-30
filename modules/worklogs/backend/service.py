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
from .schemas import (
    BlockerCreate,
    BlockerList,
    BlockerOut,
    BlockerPatch,
    BlockerSummary,
    DiaryCreate,
    DiaryDay,
    DiaryDaySummary,
    DiaryEntryOut,
    DiaryPage,
    DiaryPatch,
    DiarySummary,
    MemberTotal,
    ProjectTotals,
    WorklogCreate,
    WorklogOut,
    WorklogPage,
    WorklogPatch,
)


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


# --- Work log (diary) -------------------------------------------------------------------------------
# A personal diary of what you worked on each day. Entries are private to their author; linking one to a
# project (directly or through a task) shares it with that project's members. Only the author may change
# or delete an entry. Capabilities reuse worklog.read / worklog.create.

MAX_SUMMARY_DAYS = 400


def _parse_user(ctx: ModuleContext, user: str | None, default: str) -> uuid.UUID | None:
    user = user or default
    if user == "me":
        return ctx.actor.id
    if user == "all":
        return None
    try:
        return uuid.UUID(user)
    except ValueError as exc:
        raise ValidationFailed("user must be 'me', 'all' or a user id") from exc


def _diary_out(row: dict[str, Any], titles: dict[uuid.UUID, str]) -> DiaryEntryOut:
    return DiaryEntryOut.model_validate({**row, "task_title": titles.get(row["task_id"]) if row["task_id"] else None})


def _body(text: str) -> str:
    body = text.strip()
    if not body:
        raise ValidationFailed("Write what you worked on")
    return body


async def _load_entry(ctx: ModuleContext, entry_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.diary_get(ctx.conn, ctx.workspace.id, entry_id, ctx.actor.id)
    if row is None:
        raise NotFound("Work log entry not found")
    return row


async def _ensure_author(ctx: ModuleContext, row: dict[str, Any]) -> None:
    if row["user_id"] != ctx.actor.id:
        raise Forbidden("Only the author can change a work log entry")
    await ctx.ensure("worklog.read", project_id=row["project_id"])
    if ctx.workspace.archived:
        raise Forbidden("This workspace is archived")


async def list_diary(ctx: ModuleContext, *, user: str | None, project_id: uuid.UUID | None,
                     task_id: uuid.UUID | None, date_from: date | None, date_to: date | None,
                     cursor: str | None, limit: int | None) -> DiaryPage:
    await _ensure_read_scope(ctx, project_id)
    # Without a project filter the log is personal ("me"); a project's log shows everyone's linked entries.
    user_id = _parse_user(ctx, user, "all" if project_id else "me")
    n = clamp_limit(limit, default=200, maximum=500)
    after = None
    raw = decode_cursor(cursor)
    if raw:
        try:
            after = (date.fromisoformat(raw[0]), uuid.UUID(raw[1]))
        except (ValueError, IndexError) as exc:
            raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.diary_list(ctx.conn, ctx.workspace.id, ctx.actor.id, user_id=user_id,
                                       project_id=project_id, task_id=task_id, date_from=date_from,
                                       date_to=date_to, after=after, limit=n + 1)
    titles = await _titles(ctx, rows[:n])
    items = [_diary_out(r, titles) for r in rows[:n]]
    nxt = encode_cursor(items[-1].log_date.isoformat(), items[-1].id) if len(rows) > n else None
    return DiaryPage(items=items, next_cursor=nxt)


async def diary_summary(ctx: ModuleContext, *, user: str | None, project_id: uuid.UUID | None,
                        date_from: date, date_to: date) -> DiarySummary:
    await _ensure_read_scope(ctx, project_id)
    if date_to < date_from:
        raise ValidationFailed("'to' must not be before 'from'")
    if (date_to - date_from).days > MAX_SUMMARY_DAYS:
        raise ValidationFailed(f"The range can span at most {MAX_SUMMARY_DAYS} days")
    user_id = _parse_user(ctx, user, "all" if project_id else "me")
    rows = await repository.diary_summary(ctx.conn, ctx.workspace.id, ctx.actor.id, user_id=user_id,
                                          project_id=project_id, date_from=date_from, date_to=date_to)
    days = [DiaryDaySummary(date=r["date"], entries=int(r["entries"]), minutes=int(r["minutes"])) for r in rows]
    return DiarySummary(date_from=date_from, date_to=date_to, days=days,
                        total_entries=sum(d.entries for d in days), total_minutes=sum(d.minutes for d in days))


async def diary_day(ctx: ModuleContext, day: date) -> DiaryDay:
    """Your entries for `day`, plus what was recorded for you that day (your timesheet entries)."""
    await _ensure_read_scope(ctx, None)
    rows = await repository.diary_day_entries(ctx.conn, ctx.workspace.id, ctx.actor.id, day)
    logs = await repository.list_logs(ctx.conn, ctx.workspace.id, ctx.actor.id, user_id=ctx.actor.id,
                                      project_id=None, task_id=None, date_from=day, date_to=day, after=None,
                                      limit=200)
    titles = await _titles(ctx, [*rows, *logs])
    entries = [_diary_out(r, titles) for r in rows]
    activity = [_out(r, titles) for r in reversed(logs)]
    return DiaryDay(date=day, entries=entries, entry_minutes=sum(e.minutes or 0 for e in entries),
                    activity=activity, activity_minutes=sum(a.minutes for a in activity))


async def get_diary(ctx: ModuleContext, entry_id: uuid.UUID) -> tuple[DiaryEntryOut, str]:
    row = await _load_entry(ctx, entry_id)
    await _ensure_read_scope(ctx, row["project_id"])
    return _diary_out(row, await _titles(ctx, [row])), etag(row)


async def create_diary(ctx: ModuleContext, body: DiaryCreate) -> DiaryEntryOut:
    project_id, task_title = await _resolve_scope(ctx, body.task_id, body.project_id)
    await ctx.ensure("worklog.create", project_id=project_id)
    eid = await repository.diary_insert(ctx.conn, workspace_id=ctx.workspace.id, user_id=ctx.actor.id,
                                        project_id=project_id, task_id=body.task_id, log_date=body.log_date,
                                        body=_body(body.body), minutes=body.minutes)
    row = await _load_entry(ctx, eid)
    return _diary_out(row, {body.task_id: task_title} if body.task_id and task_title else {})


async def update_diary(ctx: ModuleContext, entry_id: uuid.UUID, body: DiaryPatch,
                       request: Request) -> tuple[DiaryEntryOut, str]:
    row = await _load_entry(ctx, entry_id)
    await _ensure_author(ctx, row)
    check_if_match(request, etag(row))
    sent = body.model_fields_set
    fields: dict[str, Any] = {}
    if "log_date" in sent:
        if body.log_date is None:
            raise ValidationFailed("log_date cannot be null")
        fields["log_date"] = body.log_date
    if "body" in sent:
        if body.body is None:
            raise ValidationFailed("body cannot be null")
        fields["body"] = _body(body.body)
    if "minutes" in sent:
        fields["minutes"] = body.minutes          # null clears the time
    if "task_id" in sent or "project_id" in sent:
        task_id = body.task_id if "task_id" in sent else row["task_id"]
        explicit = body.project_id if "project_id" in sent else (None if task_id else row["project_id"])
        project_id, _ = await _resolve_scope(ctx, task_id, explicit)
        if project_id != row["project_id"]:
            await ctx.ensure("worklog.create", project_id=project_id)
        fields.update(task_id=task_id, project_id=project_id)
    await repository.diary_update(ctx.conn, entry_id, fields)
    new = await _load_entry(ctx, entry_id)
    return _diary_out(new, await _titles(ctx, [new])), etag(new)


async def delete_diary(ctx: ModuleContext, entry_id: uuid.UUID) -> None:
    row = await _load_entry(ctx, entry_id)
    await _ensure_author(ctx, row)
    await repository.diary_delete(ctx.conn, entry_id)


# --- Project blockers -------------------------------------------------------------------------------
# What stopped or slowed a project, and for how long ("client sent no data for 3 days"). Anyone who can log
# work on the project raises or resolves a blocker; only its author or a project lead edits or deletes one.
# Capabilities reuse worklog.read / worklog.create / worklog.update.


def _blocker_out(row: dict[str, Any], today: date) -> BlockerOut:
    return BlockerOut.model_validate({
        **row, "status": "resolved" if row["resolved_on"] else "open",
        "days": domain.blocked_days(row["started_on"], row["resolved_on"], today),
    })


def _blocker_summary(rows: list[dict[str, Any]], today: date) -> BlockerSummary:
    paused = [r for r in rows if r["pauses_work"]]
    return BlockerSummary(
        open=sum(1 for r in rows if not r["resolved_on"]),
        resolved=sum(1 for r in rows if r["resolved_on"]),
        paused_days=domain.paused_days([(r["started_on"], r["resolved_on"]) for r in paused], today),
        open_paused_days=domain.paused_days([(r["started_on"], None) for r in paused if not r["resolved_on"]], today),
        longest_days=max((domain.blocked_days(r["started_on"], r["resolved_on"], today) for r in rows), default=0),
    )


def _check_dates(started_on: date, resolved_on: date | None) -> None:
    if resolved_on is not None and resolved_on < started_on:
        raise ValidationFailed("The end date cannot be before the start date")


def _clean(text: str | None) -> str | None:
    text = (text or "").strip()
    return text or None


def _title(text: str) -> str:
    title = text.strip()
    if not title:
        raise ValidationFailed("Describe what is blocking the project")
    return title


async def _load_blocker(ctx: ModuleContext, blocker_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.blocker_get(ctx.conn, ctx.workspace.id, blocker_id, ctx.actor.id)
    if row is None:
        raise NotFound("Blocker not found")
    return row


async def _ensure_can_change_blocker(ctx: ModuleContext, row: dict[str, Any]) -> None:
    if row["created_by"] == ctx.actor.id:
        await ctx.ensure("worklog.read", project_id=row["project_id"])
        if ctx.workspace.archived:
            raise Forbidden("This workspace is archived")
    else:
        await ctx.ensure("worklog.update", project_id=row["project_id"])


async def _publish_blocker(ctx: ModuleContext, kind: str, row: dict[str, Any]) -> None:
    slug = await repository.project_slug(ctx.conn, row["project_id"])
    await ctx.publish(f"blocker.{kind}", {
        "blocker_id": str(row["id"]), "title": row["title"], "project_id": str(row["project_id"]),
        "path": f"projects/{slug}/timeline" if slug else None, "category": row["category"],
        "started_on": row["started_on"].isoformat(),
        "resolved_on": row["resolved_on"].isoformat() if row["resolved_on"] else None,
    })


async def list_blockers(ctx: ModuleContext, project_id: uuid.UUID) -> BlockerList:
    await ctx.ensure("worklog.read", project_id=project_id)
    if not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, project_id):
        raise NotFound("Project not found")
    rows = await repository.blocker_list(ctx.conn, ctx.workspace.id, ctx.actor.id, project_id)
    today = date.today()
    return BlockerList(items=[_blocker_out(r, today) for r in rows], summary=_blocker_summary(rows, today))


async def get_blocker(ctx: ModuleContext, blocker_id: uuid.UUID) -> tuple[BlockerOut, str]:
    row = await _load_blocker(ctx, blocker_id)
    await ctx.ensure("worklog.read", project_id=row["project_id"])
    return _blocker_out(row, date.today()), etag(row)


async def create_blocker(ctx: ModuleContext, body: BlockerCreate) -> BlockerOut:
    await ctx.ensure("worklog.create", project_id=body.project_id)
    if not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, body.project_id):
        raise NotFound("Project not found")
    _check_dates(body.started_on, body.resolved_on)
    bid = await repository.blocker_insert(
        ctx.conn, workspace_id=ctx.workspace.id, project_id=body.project_id, title=_title(body.title),
        category=body.category, details=_clean(body.details), started_on=body.started_on,
        resolved_on=body.resolved_on, pauses_work=body.pauses_work, created_by=ctx.actor.id)
    row = await _load_blocker(ctx, bid)
    await _publish_blocker(ctx, "raised", row)
    if row["resolved_on"]:
        await _publish_blocker(ctx, "resolved", row)
    return _blocker_out(row, date.today())


async def update_blocker(ctx: ModuleContext, blocker_id: uuid.UUID, body: BlockerPatch,
                         request: Request) -> tuple[BlockerOut, str]:
    row = await _load_blocker(ctx, blocker_id)
    await _ensure_can_change_blocker(ctx, row)
    check_if_match(request, etag(row))
    sent = body.model_fields_set
    fields: dict[str, Any] = {}
    for key in ("title", "category", "started_on", "pauses_work"):
        if key in sent:
            if getattr(body, key) is None:
                raise ValidationFailed(f"{key} cannot be null")
            fields[key] = getattr(body, key)
    if "title" in fields:
        fields["title"] = _title(fields["title"])
    if "details" in sent:
        fields["details"] = _clean(body.details)
    if "resolved_on" in sent:
        fields["resolved_on"] = body.resolved_on          # null re-opens the blocker
        fields["resolved_by"] = ctx.actor.id if body.resolved_on else None
    _check_dates(fields.get("started_on", row["started_on"]), fields.get("resolved_on", row["resolved_on"]))
    await repository.blocker_update(ctx.conn, blocker_id, fields)
    new = await _load_blocker(ctx, blocker_id)
    if not row["resolved_on"] and new["resolved_on"]:
        await _publish_blocker(ctx, "resolved", new)
    return _blocker_out(new, date.today()), etag(new)


async def delete_blocker(ctx: ModuleContext, blocker_id: uuid.UUID) -> None:
    row = await _load_blocker(ctx, blocker_id)
    await _ensure_can_change_blocker(ctx, row)
    await repository.blocker_delete(ctx.conn, blocker_id)
    await ctx.audit("blocker.deleted", "blocker", blocker_id, {
        "project_id": str(row["project_id"]), "title": row["title"], "author_id": str(row["created_by"]),
    })


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor_id: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
