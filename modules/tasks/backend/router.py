"""HTTP only. Every route authorises via ctx.ensure (inside the service)."""

from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, idempotent, module_context, set_etag

from . import service
from .domain import Action
from .schemas import (
    ActivityOut,
    AssigneeOut,
    BulkResult,
    BulkUpdate,
    CommentCreate,
    CommentOut,
    DependencyCreate,
    LabelOut,
    MilestoneCreate,
    MilestoneOut,
    MilestonePatch,
    SubtaskCreate,
    SubtaskOut,
    SubtaskPatch,
    TaskActionBody,
    TaskCreate,
    TaskDetail,
    TaskMove,
    TaskOut,
    TaskPage,
    TaskPatch,
    TeamSummary,
)

router = APIRouter()
ctx_dep = module_context("tasks")

DueQ = Literal["overdue", "today", "today_or_overdue", "soon", "none"]


async def _list(ctx: ModuleContext, *, status: list[str] | None, assignee: str | None, project_id: uuid.UUID | None,
                no_project: bool, assigned_by: str | None = None, milestone_id: uuid.UUID | None, priority: str | None, label: str | None,
                q: str | None, due: str | None, open_only: bool, sort: str, cursor: str | None,
                limit: int | None) -> TaskPage:
    statuses = [s for raw in status or [] for s in raw.split(",") if s]
    return await service.list_tasks(ctx, statuses=statuses, assignee=assignee, assigned_by=assigned_by,
                                    project_id=project_id,
                                    no_project=no_project, milestone_id=milestone_id, priority=priority,
                                    label=label, q=q, due=due, open_only=open_only, sort=sort, cursor=cursor,
                                    limit=limit)


@router.get("/tasks", response_model=TaskPage)
async def list_tasks(
    status: list[str] | None = Query(None), assignee: str | None = None, project_id: uuid.UUID | None = None,
    assigned_by: str | None = Query(None, description="'me' or a user id: tasks that person assigned"),
    no_project: bool = False, milestone_id: uuid.UUID | None = None,
    priority: Literal["low", "medium", "high", "urgent"] | None = None, label: str | None = None,
    q: str | None = Query(None, max_length=200), due: DueQ | None = None, open: bool = False,
    sort: Literal["position", "due"] = "position", cursor: str | None = None,
    limit: int | None = Query(None, ge=1, le=200), ctx: ModuleContext = Depends(ctx_dep),
) -> TaskPage:
    return await _list(ctx, status=status, assignee=assignee, project_id=project_id, no_project=no_project,
                       assigned_by=assigned_by, milestone_id=milestone_id, priority=priority, label=label, q=q, due=due, open_only=open,
                       sort=sort, cursor=cursor, limit=limit)


@router.get("/projects/{project_id}/tasks", response_model=TaskPage)
async def list_project_tasks(
    project_id: uuid.UUID, status: list[str] | None = Query(None), assignee: str | None = None,
    open: bool = False, cursor: str | None = None, limit: int | None = Query(None, ge=1, le=200),
    ctx: ModuleContext = Depends(ctx_dep),
) -> TaskPage:
    return await _list(ctx, status=status, assignee=assignee, project_id=project_id, no_project=False,
                       milestone_id=None, priority=None, label=None, q=None, due=None, open_only=open,
                       sort="position", cursor=cursor, limit=limit)


@router.post("/tasks", status_code=201, response_model=TaskOut)
async def create_task(body: TaskCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> TaskOut:
    out = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_task(ctx, body))
    return TaskOut.model_validate(out)


@router.post("/tasks/bulk", response_model=BulkResult)
async def bulk_update(body: BulkUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> BulkResult:
    return BulkResult(items=await service.bulk_update(ctx, body))


@router.get("/tasks/{task_id}", response_model=TaskDetail)
async def get_task(task_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> TaskDetail:
    detail, etag = await service.get_task(ctx, task_id)
    set_etag(response, etag)
    return detail


@router.patch("/tasks/{task_id}", response_model=TaskOut)
async def update_task(task_id: uuid.UUID, body: TaskPatch, request: Request, response: Response,
                      ctx: ModuleContext = Depends(ctx_dep)) -> TaskOut:
    out, etag = await service.update_task(ctx, task_id, body, request)
    set_etag(response, etag)
    return out


@router.post("/tasks/{task_id}/move", response_model=TaskOut)
async def move_task(task_id: uuid.UUID, body: TaskMove, response: Response,
                    ctx: ModuleContext = Depends(ctx_dep)) -> TaskOut:
    out = await service.move_task(ctx, task_id, body)
    set_etag(response, service.task_etag(out))
    return out


@router.post("/tasks/{task_id}/actions/{action}", response_model=TaskOut)
async def task_action(task_id: uuid.UUID, action: Action, response: Response, body: TaskActionBody | None = None,
                      ctx: ModuleContext = Depends(ctx_dep)) -> TaskOut:
    out = await service.task_action(ctx, task_id, action, (body.reason if body else ""))
    set_etag(response, service.task_etag(out))
    return out


@router.post("/tasks/{task_id}/accept", response_model=TaskOut)
async def accept_task(task_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> TaskOut:
    out = await service.accept_task(ctx, task_id)
    set_etag(response, service.task_etag(out))
    return out


@router.get("/tasks/{task_id}/activity", response_model=list[ActivityOut])
async def task_activity(task_id: uuid.UUID, limit: int | None = Query(None, ge=1, le=500),
                        ctx: ModuleContext = Depends(ctx_dep)) -> list[ActivityOut]:
    return await service.list_activity(ctx, task_id, limit)


@router.get("/projects/{project_id}/task-team", response_model=TeamSummary)
async def team_summary(project_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> TeamSummary:
    return await service.team_summary(ctx, project_id)


@router.delete("/tasks/{task_id}", status_code=204)
async def delete_task(task_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_task(ctx, task_id)
    return Response(status_code=204)


@router.get("/task-assignees", response_model=list[AssigneeOut])
async def assignees(project_id: uuid.UUID | None = None, q: str | None = Query(None, max_length=100),
                    ctx: ModuleContext = Depends(ctx_dep)) -> list[AssigneeOut]:
    return await service.list_assignees(ctx, project_id, q)


@router.get("/task-labels", response_model=list[LabelOut])
async def labels(ctx: ModuleContext = Depends(ctx_dep)) -> list[LabelOut]:
    return await service.list_labels(ctx)


# ------------------------------------------------------------------ subtasks
@router.post("/tasks/{task_id}/subtasks", status_code=201, response_model=SubtaskOut)
async def add_subtask(task_id: uuid.UUID, body: SubtaskCreate, ctx: ModuleContext = Depends(ctx_dep)) -> SubtaskOut:
    return await service.add_subtask(ctx, task_id, body.title)


@router.patch("/tasks/{task_id}/subtasks/{subtask_id}", response_model=SubtaskOut)
async def update_subtask(task_id: uuid.UUID, subtask_id: uuid.UUID, body: SubtaskPatch,
                         ctx: ModuleContext = Depends(ctx_dep)) -> SubtaskOut:
    return await service.update_subtask(ctx, task_id, subtask_id, body)


@router.delete("/tasks/{task_id}/subtasks/{subtask_id}", status_code=204)
async def delete_subtask(task_id: uuid.UUID, subtask_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_subtask(ctx, task_id, subtask_id)
    return Response(status_code=204)


# ------------------------------------------------------------------ comments
@router.get("/tasks/{task_id}/comments", response_model=list[CommentOut])
async def comments(task_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> list[CommentOut]:
    return await service.list_comments(ctx, task_id)


@router.post("/tasks/{task_id}/comments", status_code=201, response_model=CommentOut)
async def add_comment(task_id: uuid.UUID, body: CommentCreate, ctx: ModuleContext = Depends(ctx_dep)) -> CommentOut:
    return await service.add_comment(ctx, task_id, body.body)


# ------------------------------------------------------------------ dependencies
@router.post("/tasks/{task_id}/dependencies", status_code=201, response_model=TaskDetail)
async def add_dependency(task_id: uuid.UUID, body: DependencyCreate,
                         ctx: ModuleContext = Depends(ctx_dep)) -> TaskDetail:
    return await service.add_dependency(ctx, task_id, body.blocker_id)


@router.delete("/tasks/{task_id}/dependencies/{blocker_id}", status_code=204)
async def remove_dependency(task_id: uuid.UUID, blocker_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.remove_dependency(ctx, task_id, blocker_id)
    return Response(status_code=204)


# ------------------------------------------------------------------ milestones
@router.get("/milestones", response_model=list[MilestoneOut])
async def milestones(project_id: uuid.UUID | None = None, ctx: ModuleContext = Depends(ctx_dep)) -> list[MilestoneOut]:
    return await service.list_milestones(ctx, project_id)


@router.post("/milestones", status_code=201, response_model=MilestoneOut)
async def create_milestone(body: MilestoneCreate, request: Request,
                           ctx: ModuleContext = Depends(ctx_dep)) -> MilestoneOut:
    out = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_milestone(ctx, body))
    return MilestoneOut.model_validate(out)


@router.patch("/milestones/{milestone_id}", response_model=MilestoneOut)
async def update_milestone(milestone_id: uuid.UUID, body: MilestonePatch,
                           ctx: ModuleContext = Depends(ctx_dep)) -> MilestoneOut:
    return await service.update_milestone(ctx, milestone_id, body)


@router.delete("/milestones/{milestone_id}", status_code=204)
async def delete_milestone(milestone_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_milestone(ctx, milestone_id)
    return Response(status_code=204)
