"""Use cases: authorise → validate → repository → events/notifications → audit."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    EntitySummary,
    Event,
    Forbidden,
    ModuleContext,
    NotFound,
    ValidationFailed,
    check_if_match,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
    notify,
    publish,
)

from . import domain, repository
from .repository import TaskFilters
from .schemas import (
    ActivityOut,
    AssigneeOut,
    BulkUpdate,
    CommentOut,
    LabelOut,
    MilestoneCreate,
    MilestoneOut,
    MilestonePatch,
    SubtaskOut,
    SubtaskPatch,
    TaskCreate,
    TaskDetail,
    TaskMove,
    TaskOut,
    TaskPage,
    TaskPatch,
    TeamMember,
    TeamSummary,
)

REMINDER_BATCH = 2500          # candidate tasks per reminder kind per run


# =========================================================================== helpers
def to_task(row: dict[str, Any]) -> TaskOut:
    return TaskOut.model_validate({**row, "path": domain.task_path(row["id"])})


def task_etag(row: dict[str, Any] | TaskOut) -> str:
    if isinstance(row, TaskOut):
        return etag_of(row.id, row.updated_at.isoformat())
    return etag_of(row["id"], row["updated_at"].isoformat())


def _event_payload(row: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "task_id": str(row["id"]), "title": row["title"],
        "project_id": str(row["project_id"]) if row.get("project_id") else None,
        "path": domain.task_path(row["id"]),
        "assignee_id": str(row["assignee_id"]) if row.get("assignee_id") else None,
        "status": row["status"], "priority": row["priority"],
        "due_date": row["due_date"].isoformat() if row.get("due_date") else None,
        **extra,
    }


async def ensure_read_scope(ctx: ModuleContext, project_id: uuid.UUID | None) -> None:
    """Read access for list-style routes.

    With a project: the project role decides. Without one: workspace members need task.read; a project guest
    (no workspace role — the platform guard already proved they belong to a project here) is allowed and
    every query is narrowed to their projects by core.can_read_entity.
    """
    if project_id is not None or await ctx.can("task.read"):
        await ctx.ensure("task.read", project_id=project_id)


async def _load_visible(ctx: ModuleContext, task_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get_task(ctx.conn, ctx.workspace.id, task_id, ctx.actor.id)
    if row is None:
        raise NotFound("Task not found")
    return row


async def _validate_scope(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                          milestone_id: uuid.UUID | None, assignee_id: uuid.UUID | None) -> None:
    if project_id is not None and await repository.project_in_workspace(conn, workspace_id, project_id) is None:
        raise NotFound("Project not found")
    if milestone_id is not None:
        ms = await repository.get_milestone(conn, workspace_id, milestone_id, None)
        if ms is None or ms["project_id"] != project_id:
            raise ValidationFailed("Milestone must belong to the task's project")
    if assignee_id is not None and not await repository.can_user_read(conn, workspace_id, project_id, assignee_id):
        raise ValidationFailed("The assignee does not have access to this workspace or project")


def _link(slug: str | None, task_id: object) -> str:
    return f"/w/{slug}/{domain.task_path(task_id)}"


async def _notify_all(conn: AsyncConnection, workspace_id: uuid.UUID, users: list[uuid.UUID | None],
                      actor_id: uuid.UUID | None, *, type: str, title: str, body: str, task_id: object,
                      skip: set[uuid.UUID] | None = None) -> set[uuid.UUID]:
    """Notify each distinct user once, never the actor (nor anyone in `skip`). Returns who was notified."""
    wanted = [u for u in dict.fromkeys(users) if u is not None and u != actor_id and not (skip and u in skip)]
    if not wanted:
        return set()
    slug = await repository.workspace_slug(conn, workspace_id)
    project_id = await repository.task_project(conn, task_id)
    readable = set(await repository.readable_users(conn, workspace_id, project_id, wanted))
    sent: set[uuid.UUID] = set()
    for uid in wanted:
        if uid not in readable:      # e.g. a creator who has since lost access to the project
            continue
        await notify(conn, user_id=uid, workspace_id=workspace_id, type=type, title=title, body=body,
                     link=_link(slug, task_id), actor_id=actor_id)
        sent.add(uid)
    return sent


async def _notify_assigned(conn: AsyncConnection, row: dict[str, Any], actor_id: uuid.UUID | None,
                           previous: uuid.UUID | None = None) -> None:
    who = await repository.user_name(conn, actor_id)
    due = f" · due {row['due_date']:%a %d %b}" if row.get("due_date") else ""
    where = f" · {row['project_name']}" if row.get("project_name") else ""
    await _notify_all(conn, row["workspace_id"], [row["assignee_id"]], actor_id, type="task.assigned",
                      title=f"{who} assigned you “{row['title']}”",
                      body=f"Priority {row['priority']}{due}{where}", task_id=row["id"])
    if previous is not None and previous != row["assignee_id"]:
        await _notify_all(conn, row["workspace_id"], [previous], actor_id, type="task.unassigned",
                          title=f"{who} reassigned “{row['title']}”",
                          body=f"Now assigned to {row['assignee']['display_name']}" if row.get("assignee")
                          else "It is no longer assigned to you", task_id=row["id"])


async def _notify_status(conn: AsyncConnection, old: dict[str, Any], new: dict[str, Any],
                         actor_id: uuid.UUID | None, note: str) -> None:
    who = await repository.user_name(conn, actor_id)
    verb = domain.status_change_verb(old["status"], new["status"])
    done = new["status"] == "done"
    body = note.strip() or f"{domain.STATUS_LABEL[old['status']]} → {domain.STATUS_LABEL[new['status']]}"
    await _notify_all(conn, new["workspace_id"], list(await repository.status_watchers(conn, new)), actor_id,
                      type="task.completed" if done else "task.status_changed",
                      title=f"{who} {verb} “{new['title']}”", body=body[:300], task_id=new["id"])


async def _log(conn: AsyncConnection, row: dict[str, Any], actor_id: uuid.UUID | None, kind: str,
               from_value: Any = None, to_value: Any = None, note: str = "",
               data: dict[str, Any] | None = None) -> None:
    def s(v: Any) -> str | None:
        return None if v is None else (v.isoformat() if isinstance(v, date) else str(v))
    await repository.insert_activity(conn, workspace_id=row["workspace_id"], task_id=row["id"],
                                     project_id=row["project_id"], actor_id=actor_id, kind=kind,
                                     from_value=s(from_value), to_value=s(to_value), note=note, data=data)


def _person(p: dict[str, Any] | None) -> str | None:
    return p["display_name"] if p else None


async def _record_changes(conn: AsyncConnection, old: dict[str, Any], new: dict[str, Any], fields: list[str],
                          actor_id: uuid.UUID | None, note: str = "") -> None:
    """History rows + notifications for a change that has already been written."""
    if "assignee_id" in fields:
        await _log(conn, new, actor_id, "assigned", _person(old.get("assignee")), _person(new.get("assignee")),
                   data={"from": str(old["assignee_id"]) if old["assignee_id"] else None,
                         "to": str(new["assignee_id"]) if new["assignee_id"] else None})
        if new["assignee_id"] is not None:
            await _notify_assigned(conn, new, actor_id, previous=old["assignee_id"])
        elif old["assignee_id"] is not None:
            await _notify_all(conn, new["workspace_id"], [old["assignee_id"]], actor_id, type="task.unassigned",
                              title=f"{await repository.user_name(conn, actor_id)} unassigned you from "
                                    f"“{new['title']}”", body="", task_id=new["id"])
    if "status" in fields:
        await _log(conn, new, actor_id, "status", old["status"], new["status"], note=note,
                   data={"verb": domain.status_change_verb(old["status"], new["status"])})
        await _notify_status(conn, old, new, actor_id, note)
    if "priority" in fields:
        await _log(conn, new, actor_id, "priority", old["priority"], new["priority"])
    if "due_date" in fields:
        await _log(conn, new, actor_id, "due_date", old["due_date"], new["due_date"])
    if "title" in fields:
        await _log(conn, new, actor_id, "title", old["title"], new["title"])
    if "milestone_id" in fields:
        await _log(conn, new, actor_id, "milestone", old.get("milestone_title"), new.get("milestone_title"))


async def create_task_record(conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID, *, title: str,
                             description: str = "", status: str = "todo", priority: str = "medium",
                             due_date: date | None = None, assignee_id: uuid.UUID | None = None,
                             project_id: uuid.UUID | None = None, milestone_id: uuid.UUID | None = None,
                             labels: list[str] | None = None, source_event_id: uuid.UUID | None = None,
                             trace_id: str | None = None) -> dict[str, Any] | None:
    """Shared by the HTTP route, the port, the automation action and the event handler.

    Validates scope, writes the row, publishes task.created (+ assigned/completed), records the history and
    notifies the assignee. Returns None when `source_event_id` was already turned into a task (idempotent replay).
    """
    await _validate_scope(conn, workspace_id, project_id, milestone_id, assignee_id)
    now = datetime.now(UTC)
    new_id = await repository.insert_task(
        conn, workspace_id=workspace_id, project_id=project_id, milestone_id=milestone_id, title=title.strip(),
        description=description, status=status, priority=priority, due_date=due_date, assignee_id=assignee_id,
        created_by=actor_id, completed_at=now if status == "done" else None, source_event_id=source_event_id,
        assigned_by=actor_id if assignee_id else None, assigned_at=now if assignee_id else None,
        accepted_at=now if assignee_id is not None and assignee_id == actor_id else None,
        started_at=now if status in ("in_progress", "done") else None,
    )
    if new_id is None:
        return None
    if labels:
        await repository.set_labels(conn, workspace_id, new_id, labels)
    row = await repository.get_task(conn, workspace_id, new_id, None)
    assert row is not None
    await _log(conn, row, actor_id, "created", None, status)
    payload = _event_payload(row)
    await publish(conn, "task.created", payload, workspace_id=workspace_id, actor_id=actor_id, trace_id=trace_id)
    if assignee_id is not None:
        await _log(conn, row, actor_id, "assigned", None, _person(row.get("assignee")),
                   data={"from": None, "to": str(assignee_id)})
        await publish(conn, "task.assigned", payload, workspace_id=workspace_id, actor_id=actor_id, trace_id=trace_id)
        await _notify_assigned(conn, row, actor_id)
    if status == "done":
        await publish(conn, "task.completed", payload, workspace_id=workspace_id, actor_id=actor_id,
                      trace_id=trace_id)
    return row


# =========================================================================== tasks
async def list_tasks(ctx: ModuleContext, *, statuses: list[str] | None, assignee: str | None,
                     assigned_by: str | None,
                     project_id: uuid.UUID | None, no_project: bool, milestone_id: uuid.UUID | None,
                     priority: str | None, label: str | None, q: str | None, due: str | None,
                     open_only: bool, sort: str, cursor: str | None, limit: int | None) -> TaskPage:
    await ensure_read_scope(ctx, project_id)
    for s in statuses or []:
        if s not in domain.STATUSES:
            raise ValidationFailed(f"Unknown status {s!r}")
    f = TaskFilters(statuses=statuses or None, project_id=project_id, no_project=no_project,
                    milestone_id=milestone_id, priority=priority, label=label or None, q=(q or "").strip() or None,
                    open_only=open_only)
    if assignee == "me":
        f.assignee_id = ctx.actor.id
    elif assignee == "none":
        f.unassigned = True
    elif assignee:
        try:
            f.assignee_id = uuid.UUID(assignee)
        except ValueError as exc:
            raise ValidationFailed("assignee must be 'me', 'none' or a user id") from exc
    if assigned_by == "me":
        f.assigned_by = ctx.actor.id
    elif assigned_by:
        try:
            f.assigned_by = uuid.UUID(assigned_by)
        except ValueError as exc:
            raise ValidationFailed("assigned_by must be 'me' or a user id") from exc
    if due == "none":
        f.no_due = True
    elif due:
        today = domain.today_in(ctx.workspace.timezone)
        f.due_from, f.due_to, require_open = domain.due_window(due, today)
        f.open_only = f.open_only or require_open
    n = clamp_limit(limit, default=100, maximum=200)
    after: tuple[Any, uuid.UUID] | None = None
    raw = decode_cursor(cursor)
    if raw:
        try:
            key: Any = date.fromisoformat(raw[0]) if sort == "due" else float(raw[0])
            after = (key, uuid.UUID(raw[1]))
        except (ValueError, IndexError) as exc:
            raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_tasks(ctx.conn, ctx.workspace.id, ctx.actor.id, f, sort=sort, after=after,
                                       limit=n + 1)
    items = [to_task(r) for r in rows[:n]]
    nxt = None
    if len(rows) > n:
        last = items[-1]
        key_val = (last.due_date or date(9999, 12, 31)).isoformat() if sort == "due" else repr(last.position)
        nxt = encode_cursor(key_val, last.id)
    return TaskPage(items=items, next_cursor=nxt)


async def get_task(ctx: ModuleContext, task_id: uuid.UUID) -> tuple[TaskDetail, str]:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.read", project_id=row["project_id"])
    subtasks = await repository.list_subtasks(ctx.conn, task_id)
    deps = await repository.dependencies(ctx.conn, task_id, ctx.actor.id)
    detail = TaskDetail.model_validate({
        **row, "path": domain.task_path(row["id"]), "subtasks": subtasks,
        "blocked_by": deps["blocked_by"], "blocking": deps["blocking"],
    })
    return detail, task_etag(row)


async def create_task(ctx: ModuleContext, body: TaskCreate) -> TaskOut:
    await ctx.ensure("task.create", project_id=body.project_id)
    if body.assignee_id is not None and body.assignee_id != ctx.actor.id:
        await ctx.ensure("task.assign", project_id=body.project_id)
    row = await create_task_record(
        ctx.conn, ctx.workspace.id, ctx.actor.id, title=body.title, description=body.description,
        status=body.status, priority=body.priority, due_date=body.due_date, assignee_id=body.assignee_id,
        project_id=body.project_id, milestone_id=body.milestone_id, labels=body.labels, trace_id=ctx.trace_id,
    )
    assert row is not None
    return to_task(row)


async def _check_assign(ctx: ModuleContext, row: dict[str, Any], new_assignee: uuid.UUID | None) -> None:
    """Taking an unassigned task yourself needs only task.update; anything else needs task.assign."""
    if new_assignee != ctx.actor.id or row["assignee_id"] is not None:
        await ctx.ensure("task.assign", project_id=row["project_id"])
    if new_assignee is not None and not await repository.can_user_read(
            ctx.conn, ctx.workspace.id, row["project_id"], new_assignee):
        raise ValidationFailed("The assignee does not have access to this workspace or project")


async def _write_changes(ctx: ModuleContext, row: dict[str, Any], changes: dict[str, Any], *,
                         labels_changed: bool = False, note: str = "") -> dict[str, Any]:
    """Apply validated field changes plus their bookkeeping, then history, events and notifications."""
    now = datetime.now(UTC)
    if "status" in changes:
        new_status = changes["status"]
        changes["completed_at"] = domain.completed_at_for(row["status"], new_status, row["completed_at"], now)
        if new_status in ("in_progress", "done") and row["started_at"] is None:
            changes["started_at"] = now
        changes["blocked_reason"] = (note.strip()[:1000] or None) if new_status == "blocked" else None
        if "position" not in changes:
            changes["position"] = await repository.column_max(ctx.conn, ctx.workspace.id, new_status) \
                + domain.POSITION_STEP
        if (new_status in ("in_progress", "done") and row["assignee_id"] == ctx.actor.id
                and row["accepted_at"] is None):
            changes["accepted_at"] = now   # starting or finishing your own task implies accepting it
    if "assignee_id" in changes:
        assignee = changes["assignee_id"]
        changes["assigned_by"] = ctx.actor.id if assignee else None
        changes["assigned_at"] = now if assignee else None
        changes["accepted_at"] = now if assignee is not None and assignee == ctx.actor.id else None
    await repository.update_task(ctx.conn, row["id"], changes)
    if labels_changed and not changes:
        await repository.update_task(ctx.conn, row["id"], {"title": row["title"]})  # bump updated_at / ETag
    new = await repository.get_task(ctx.conn, ctx.workspace.id, row["id"], None)
    assert new is not None
    fields = sorted([*changes, *(["labels"] if labels_changed else [])])
    await _record_changes(ctx.conn, row, new, fields, ctx.actor.id, note)
    await _publish_changes(ctx, row, new, fields)
    return new


async def update_task(ctx: ModuleContext, task_id: uuid.UUID, body: TaskPatch, request: Request) -> tuple[TaskOut, str]:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    check_if_match(request, task_etag(row))
    sent = body.model_fields_set
    changes: dict[str, Any] = {}
    for field in ("title", "description", "status", "priority", "due_date", "assignee_id", "milestone_id"):
        if field in sent:
            value = getattr(body, field)
            if field in ("title", "status", "priority", "description") and value is None:
                raise ValidationFailed(f"{field} cannot be null")
            if value != row[field]:
                changes[field] = value
    if "assignee_id" in changes:
        await _check_assign(ctx, row, changes["assignee_id"])
    if changes.get("milestone_id") is not None:
        await _validate_scope(ctx.conn, ctx.workspace.id, row["project_id"], changes["milestone_id"], None)
    labels_changed = False
    if body.labels is not None:
        current = sorted(lbl["name"].lower() for lbl in row["labels"])
        if sorted(n.lower() for n in body.labels) != current:
            await repository.set_labels(ctx.conn, ctx.workspace.id, task_id, body.labels)
            labels_changed = True
    if not changes and not labels_changed:
        return to_task(row), task_etag(row)
    new = await _write_changes(ctx, row, changes, labels_changed=labels_changed)
    return to_task(new), task_etag(new)


async def _publish_changes(ctx: ModuleContext, old: dict[str, Any], new: dict[str, Any], fields: list[str]) -> None:
    fields = [f for f in fields if f not in ("position", "completed_at", "assigned_by", "assigned_at", "accepted_at",
                                             "started_at", "blocked_reason")]
    if not fields:
        return
    payload = _event_payload(new)
    await ctx.publish("task.updated", {**payload, "changed": fields})
    if "assignee_id" in fields and new["assignee_id"] is not None:
        await ctx.publish("task.assigned", {**payload, "previous_assignee_id":
                                            str(old["assignee_id"]) if old["assignee_id"] else None})
    if "status" in fields and new["status"] == "done" and old["status"] != "done":
        await ctx.publish("task.completed", payload)


async def move_task(ctx: ModuleContext, task_id: uuid.UUID, body: TaskMove) -> TaskOut:
    """Board drag & drop: change column and/or order. Neighbour ids come from the client's current view."""
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    if task_id in (body.after_id, body.before_id):
        raise ValidationFailed("A task cannot be positioned relative to itself")
    ws = ctx.workspace.id
    for _attempt in range(2):
        after = await repository.position_of(ctx.conn, ws, body.after_id)
        before = await repository.position_of(ctx.conn, ws, body.before_id)
        if (body.after_id and after is None) or (body.before_id and before is None):
            raise NotFound("Neighbouring task not found")
        cmax = await repository.column_max(ctx.conn, ws, body.status)
        if after is not None and before is not None and after > before:
            after, before = before, after
        pos = domain.position_between(after, before, cmax)
        if pos is not None:
            break
        await repository.renumber_column(ctx.conn, ws, body.status)
    else:  # pragma: no cover - renumbering always opens a gap
        raise ValidationFailed("Could not position task")
    changes: dict[str, Any] = {"position": pos}
    if body.status != row["status"]:
        changes["status"] = body.status
    return to_task(await _write_changes(ctx, row, changes))


# =========================================================================== work actions
async def task_action(ctx: ModuleContext, task_id: uuid.UUID, action: str, reason: str) -> TaskOut:
    """Start / Pause / Block / Done / Reopen — a status change with an optional reason in the history."""
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    target = domain.ACTION_STATUS.get(action)
    if target is None:
        raise ValidationFailed(f"Unknown action {action!r}")
    # The explicit Block action asks for a reason. Board drag, PATCH and bulk updates may block without
    # one on purpose (a quick triage move shouldn't fail); the board then offers an optional reason, which
    # it saves through this action (the already-blocked branch below).
    if action == "block" and not reason.strip():
        raise ValidationFailed("Say what is blocking the task")
    if row["status"] == target:
        if action == "block" and reason.strip() != (row["blocked_reason"] or ""):
            await repository.update_task(ctx.conn, task_id, {"blocked_reason": reason.strip()[:1000]})
            await _log(ctx.conn, row, ctx.actor.id, "status", row["status"], target, note=reason.strip(),
                       data={"verb": "blocked"})
            row = await _load_visible(ctx, task_id)
        return to_task(row)
    return to_task(await _write_changes(ctx, row, {"status": target}, note=reason))


async def accept_task(ctx: ModuleContext, task_id: uuid.UUID) -> TaskOut:
    """The assignee acknowledges a task. Records accepted_at and tells whoever assigned it."""
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.read", project_id=row["project_id"])
    if row["assignee_id"] != ctx.actor.id:
        raise Forbidden("Only the assignee can accept this task")
    if row["accepted_at"] is not None:
        return to_task(row)
    await repository.update_task(ctx.conn, task_id, {"accepted_at": datetime.now(UTC)})
    new = await _load_visible(ctx, task_id)
    await _log(ctx.conn, new, ctx.actor.id, "accepted")
    who = await repository.user_name(ctx.conn, ctx.actor.id)
    await _notify_all(ctx.conn, ctx.workspace.id, [row["assigned_by"]], ctx.actor.id, type="task.accepted",
                      title=f"{who} accepted “{row['title']}”", body="", task_id=task_id)
    return to_task(new)


async def bulk_update(ctx: ModuleContext, body: BulkUpdate) -> list[TaskOut]:
    """Bulk assign / reassign / status / priority. All-or-nothing: any refusal rolls the whole request back."""
    sent = body.model_fields_set - {"task_ids"}
    if not sent:
        raise ValidationFailed("Nothing to change")
    if "status" in sent and body.status is None:
        raise ValidationFailed("status cannot be null")
    if "priority" in sent and body.priority is None:
        raise ValidationFailed("priority cannot be null")
    out: list[TaskOut] = []
    for task_id in dict.fromkeys(body.task_ids):
        row = await _load_visible(ctx, task_id)
        await ctx.ensure("task.update", project_id=row["project_id"])
        changes: dict[str, Any] = {}
        if "assignee_id" in sent and body.assignee_id != row["assignee_id"]:
            await _check_assign(ctx, row, body.assignee_id)
            changes["assignee_id"] = body.assignee_id
        if "status" in sent and body.status != row["status"]:
            changes["status"] = body.status
        if "priority" in sent and body.priority != row["priority"]:
            changes["priority"] = body.priority
        out.append(to_task(await _write_changes(ctx, row, changes)) if changes else to_task(row))
    return out


async def list_activity(ctx: ModuleContext, task_id: uuid.UUID, limit: int | None) -> list[ActivityOut]:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.read", project_id=row["project_id"])
    rows = await repository.list_activity(ctx.conn, task_id, clamp_limit(limit, default=100, maximum=500))
    return [ActivityOut.model_validate(r) for r in rows]


# =========================================================================== team (owner's control centre)
async def team_summary(ctx: ModuleContext, project_id: uuid.UUID) -> TeamSummary:
    """Owners, leads and workspace managers see everyone's workload; others see only their own row."""
    if await repository.project_in_workspace(ctx.conn, ctx.workspace.id, project_id) is None:
        raise NotFound("Project not found")
    await ctx.ensure("task.read", project_id=project_id)
    can_all = await ctx.can("task.team.read", project_id=project_id)
    today = domain.today_in(ctx.workspace.timezone)
    week_start = today - timedelta(days=today.weekday())
    rows = await repository.team_summary(ctx.conn, ctx.workspace.id, project_id, today, week_start,
                                         None if can_all else ctx.actor.id)
    members = [TeamMember.model_validate({
        **r, "user": {"id": r["id"], "display_name": r["display_name"], "avatar_url": r["avatar_url"]},
        "open": int(r["todo"]) + int(r["in_progress"]) + int(r["blocked"]),
    }) for r in rows]
    return TeamSummary(project_id=project_id, can_view_all=can_all, week_start=week_start, members=members,
                       unassigned_open=await repository.unassigned_open(ctx.conn, project_id) if can_all else 0)


# =========================================================================== scheduled jobs
async def due_reminders(conn: AsyncConnection, limit: int = REMINDER_BATCH) -> int:
    """Hourly: "due tomorrow" and "overdue" reminders to the assignee (overdue also to whoever assigned it),
    at most once per task, person, kind and local day. At most `limit` tasks of each kind per run; the
    rest are picked up by the next runs."""
    sent = 0
    for r in await repository.due_reminder_candidates(conn, limit):
        if r["kind"] == "due_tomorrow":
            recipients = [r["assignee_id"]]
            title, typ = f"“{r['title']}” is due tomorrow", "task.due_soon"
            body = f"Due {r['due_date']:%a %d %b}"
        else:
            recipients = [r["assignee_id"], r["assigned_by"]]
            days = (r["today"] - r["due_date"]).days
            title, typ = f"“{r['title']}” is overdue", "task.overdue"
            body = f"Was due {r['due_date']:%a %d %b} ({days} day{'s' if days != 1 else ''} ago)"
        for uid in dict.fromkeys(u for u in recipients if u is not None):
            if not await repository.can_user_read(conn, r["workspace_id"], r["project_id"], uid):
                continue
            if not await repository.claim_reminder(conn, r["workspace_id"], r["id"], uid, r["kind"], r["today"]):
                continue
            await notify(conn, user_id=uid, workspace_id=r["workspace_id"], type=typ, title=title, body=body,
                         link=_link(r["slug"], r["id"]))
            sent += 1
    return sent


async def delete_task(ctx: ModuleContext, task_id: uuid.UUID) -> None:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.delete", project_id=row["project_id"])
    await repository.delete_task(ctx.conn, task_id)
    await ctx.publish("task.deleted", {**_event_payload(row), "path": None})
    await ctx.audit("task.deleted", "task", task_id, {"title": row["title"],
                                                      "project_id": str(row["project_id"]) if row["project_id"] else None})


async def list_assignees(ctx: ModuleContext, project_id: uuid.UUID | None, q: str | None) -> list[AssigneeOut]:
    await ensure_read_scope(ctx, project_id)
    rows = await repository.assignees(ctx.conn, ctx.workspace.id, project_id, (q or "").strip() or None)
    return [AssigneeOut.model_validate(r) for r in rows]


async def list_labels(ctx: ModuleContext) -> list[LabelOut]:
    await ensure_read_scope(ctx, None)
    return [LabelOut.model_validate(r) for r in await repository.list_labels(ctx.conn, ctx.workspace.id)]


# =========================================================================== subtasks
async def add_subtask(ctx: ModuleContext, task_id: uuid.UUID, title: str) -> SubtaskOut:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    sub = await repository.insert_subtask(ctx.conn, ctx.workspace.id, task_id, title.strip())
    return SubtaskOut.model_validate(sub)


async def update_subtask(ctx: ModuleContext, task_id: uuid.UUID, subtask_id: uuid.UUID,
                         body: SubtaskPatch) -> SubtaskOut:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    fields = {k: getattr(body, k) for k in body.model_fields_set if getattr(body, k) is not None}
    sub = await repository.update_subtask(ctx.conn, task_id, subtask_id, fields)
    if sub is None:
        raise NotFound("Subtask not found")
    return SubtaskOut.model_validate(sub)


async def delete_subtask(ctx: ModuleContext, task_id: uuid.UUID, subtask_id: uuid.UUID) -> None:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    if not await repository.delete_subtask(ctx.conn, task_id, subtask_id):
        raise NotFound("Subtask not found")


# =========================================================================== comments
async def list_comments(ctx: ModuleContext, task_id: uuid.UUID) -> list[CommentOut]:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.read", project_id=row["project_id"])
    return [CommentOut.model_validate(c) for c in await repository.list_comments(ctx.conn, task_id)]


async def add_comment(ctx: ModuleContext, task_id: uuid.UUID, body: str) -> CommentOut:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    text_ = body.strip()
    cid = await repository.insert_comment(ctx.conn, ctx.workspace.id, task_id, ctx.actor.id, text_)
    comment = await repository.get_comment(ctx.conn, cid)
    assert comment is not None
    await _log(ctx.conn, row, ctx.actor.id, "comment", note=text_[:500], data={"comment_id": str(cid)})
    who = await repository.user_name(ctx.conn, ctx.actor.id)
    mentioned: set[uuid.UUID] = set()
    tokens = domain.mention_tokens(text_)
    if tokens:
        people = await repository.assignees(ctx.conn, ctx.workspace.id, row["project_id"], None)
        hits = [p["id"] for p in people if domain.person_handles(p["display_name"], p.get("email")) & tokens]
        mentioned = await _notify_all(ctx.conn, ctx.workspace.id, list(hits), ctx.actor.id, type="task.mentioned",
                                      title=f"{who} mentioned you on “{row['title']}”", body=text_[:200],
                                      task_id=task_id)
    await _notify_all(ctx.conn, ctx.workspace.id, [row["assignee_id"], row["created_by"], row["assigned_by"]],
                      ctx.actor.id, type="task.commented", title=f"{who} commented on “{row['title']}”",
                      body=text_[:200], task_id=task_id, skip=mentioned)
    return CommentOut.model_validate(comment)


# =========================================================================== dependencies
async def add_dependency(ctx: ModuleContext, task_id: uuid.UUID, blocker_id: uuid.UUID) -> TaskDetail:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    if blocker_id == task_id:
        raise ValidationFailed("A task cannot block itself")
    await _load_visible(ctx, blocker_id)
    if await repository.would_cycle(ctx.conn, blocker_id, task_id):
        raise ValidationFailed("That dependency would create a cycle")
    await repository.add_dependency(ctx.conn, ctx.workspace.id, blocker_id, task_id, ctx.actor.id)
    return (await get_task(ctx, task_id))[0]


async def remove_dependency(ctx: ModuleContext, task_id: uuid.UUID, blocker_id: uuid.UUID) -> None:
    row = await _load_visible(ctx, task_id)
    await ctx.ensure("task.update", project_id=row["project_id"])
    if not await repository.remove_dependency(ctx.conn, blocker_id, task_id):
        raise NotFound("Dependency not found")


# =========================================================================== milestones
def to_milestone(row: dict[str, Any]) -> MilestoneOut:
    total, done = int(row["total"]), int(row["done"])
    return MilestoneOut.model_validate({**row, "percent": round(100 * done / total) if total else 0})


async def list_milestones(ctx: ModuleContext, project_id: uuid.UUID | None) -> list[MilestoneOut]:
    await ensure_read_scope(ctx, project_id)
    rows = await repository.list_milestones(ctx.conn, ctx.workspace.id, ctx.actor.id, project_id)
    return [to_milestone(r) for r in rows]


async def _load_milestone(ctx: ModuleContext, milestone_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get_milestone(ctx.conn, ctx.workspace.id, milestone_id, ctx.actor.id)
    if row is None:
        raise NotFound("Milestone not found")
    return row


async def create_milestone(ctx: ModuleContext, body: MilestoneCreate) -> MilestoneOut:
    await ctx.ensure("milestone.manage", project_id=body.project_id)
    if await repository.project_in_workspace(ctx.conn, ctx.workspace.id, body.project_id) is None:
        raise NotFound("Project not found")
    mid = await repository.insert_milestone(ctx.conn, workspace_id=ctx.workspace.id, project_id=body.project_id,
                                            title=body.title.strip(), description=body.description,
                                            due_date=body.due_date, created_by=ctx.actor.id)
    return to_milestone(await _load_milestone(ctx, mid))


async def update_milestone(ctx: ModuleContext, milestone_id: uuid.UUID, body: MilestonePatch) -> MilestoneOut:
    row = await _load_milestone(ctx, milestone_id)
    await ctx.ensure("milestone.manage", project_id=row["project_id"])
    sent = body.model_fields_set
    fields: dict[str, Any] = {k: getattr(body, k) for k in ("title", "description", "due_date") if k in sent}
    if fields.get("title") is None and "title" in fields:
        raise ValidationFailed("title cannot be null")
    completing = False
    if body.completed is not None:
        if body.completed and row["completed_at"] is None:
            fields["completed_at"], completing = datetime.now(UTC), True
        elif not body.completed:
            fields["completed_at"] = None
    await repository.update_milestone(ctx.conn, milestone_id, fields)
    new = await _load_milestone(ctx, milestone_id)
    if completing:
        await ctx.publish("milestone.completed", {
            "milestone_id": str(milestone_id), "title": new["title"], "project_id": str(new["project_id"]),
            "path": domain.milestone_path(new["project_slug"], milestone_id), "assignee_id": None,
            "total": int(new["total"]), "done": int(new["done"]),
        })
    return to_milestone(new)


async def delete_milestone(ctx: ModuleContext, milestone_id: uuid.UUID) -> None:
    row = await _load_milestone(ctx, milestone_id)
    await ctx.ensure("milestone.manage", project_id=row["project_id"])
    await repository.delete_milestone(ctx.conn, milestone_id)
    await ctx.audit("milestone.deleted", "milestone", milestone_id, {"title": row["title"]})


# =========================================================================== platform hooks
def _task_summary(r: dict[str, Any]) -> EntitySummary:
    bits = [r["project_name"] or "", f"due {r['due_date']:%d %b}" if r.get("due_date") else ""]
    return EntitySummary(type="task", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=r["title"], subtitle=" · ".join(b for b in bits if b), path=domain.task_path(r["id"]),
                         icon="check-square", status=r["status"])


def _milestone_summary(r: dict[str, Any]) -> EntitySummary:
    return EntitySummary(type="milestone", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=r["title"], subtitle=r["project_name"] or "",
                         path=domain.milestone_path(r["project_slug"], r["id"]), icon="milestone",
                         status="completed" if r["completed_at"] else "open")


async def resolve_tasks(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                        viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_task_summary(r) for r in await repository.resolve_tasks(conn, workspace_id, ids, viewer_id)]


async def resolve_milestones(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                             viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_milestone_summary(r) for r in await repository.resolve_milestones(conn, workspace_id, ids, viewer_id)]


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[EntitySummary]:
    tasks = [_task_summary(r) for r in await repository.search_tasks(conn, workspace_ids, q, viewer_id, limit)]
    milestones = [_milestone_summary(r)
                  for r in await repository.search_milestones(conn, workspace_ids, q, viewer_id, limit)]
    return (tasks + milestones)[:limit]


async def project_stats(conn: AsyncConnection, project_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict[str, int]]:
    today = datetime.now(UTC).date()
    rows = await repository.project_stats(conn, project_ids, today)
    return {r["project_id"]: {"total": int(r["total"]), "done": int(r["done"]), "overdue": int(r["overdue"])}
            for r in rows}


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor_id: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)


async def create_task_action(conn: AsyncConnection, workspace_id: uuid.UUID, params: dict[str, Any],
                             event: Event) -> dict[str, Any]:
    """Automation action `tasks.create_task` — params {title, due_in_days?, assignee_id?}."""
    title = str(params.get("title") or "").strip()
    if not title:
        raise ValidationFailed("tasks.create_task needs a title")
    due: date | None = None
    if params.get("due_in_days") is not None:
        due = datetime.now(UTC).date() + timedelta(days=int(params["due_in_days"]))
    assignee = uuid.UUID(str(params["assignee_id"])) if params.get("assignee_id") else None
    project = event.payload.get("project_id")
    actor = event.actor_id or await repository.workspace_owner(conn, workspace_id)
    assert actor is not None
    row = await create_task_record(conn, workspace_id, actor, title=title[:300], due_date=due, assignee_id=assignee,
                                   project_id=uuid.UUID(str(project)) if project else None, trace_id=event.trace_id)
    assert row is not None
    return {"task_id": str(row["id"]), "title": row["title"], "path": domain.task_path(row["id"])}
