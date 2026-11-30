"""The only place tasks SQL lives. Every read takes a viewer and filters with core.can_read_entity."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import as_json, execute, fetch_all, fetch_one, fetch_val

_TASK_SELECT = """
select t.id, t.workspace_id, t.project_id, t.milestone_id, t.title, t.description, t.status, t.priority,
       t.due_date, t.position, t.completed_at, t.created_by, t.created_at, t.updated_at, t.assignee_id,
       t.assigned_by, t.assigned_at, t.accepted_at, t.started_at, t.blocked_reason,
       p.name as project_name, p.slug as project_slug, m.title as milestone_title,
       case when u.id is null then null
            else jsonb_build_object('id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) end
         as assignee,
       case when ab.id is null then null
            else jsonb_build_object('id', ab.id, 'display_name', ab.display_name, 'avatar_url', ab.avatar_url) end
         as assigner,
       coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'color', l.color) order by l.name)
                 from tasks.task_label_assignments a join tasks.task_labels l on l.id = a.label_id
                 where a.task_id = t.id), '[]'::jsonb) as labels,
       (select count(*) from tasks.subtasks s where s.task_id = t.id) as subtasks_total,
       (select count(*) from tasks.subtasks s where s.task_id = t.id and s.done) as subtasks_done,
       (select count(*) from tasks.task_comments c where c.task_id = t.id) as comment_count
from tasks.tasks t
left join core.projects p on p.id = t.project_id
left join tasks.milestones m on m.id = t.milestone_id
left join core.users u on u.id = t.assignee_id
left join core.users ab on ab.id = t.assigned_by
"""


@dataclass
class TaskFilters:
    statuses: list[str] | None = None
    assignee_id: uuid.UUID | None = None
    assigned_by: uuid.UUID | None = None
    unassigned: bool = False
    project_id: uuid.UUID | None = None
    no_project: bool = False
    milestone_id: uuid.UUID | None = None
    priority: str | None = None
    label: str | None = None
    q: str | None = None
    due_from: date | None = None
    due_to: date | None = None
    no_due: bool = False
    open_only: bool = False


# --------------------------------------------------------------------------- tasks
async def get_task(conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID,
                   viewer_id: uuid.UUID | None) -> dict[str, Any] | None:
    """`viewer_id=None` skips the visibility check (event handlers / ports acting as the system)."""
    return await fetch_one(
        conn,
        _TASK_SELECT + """ where t.workspace_id = :w and t.id = :id
              and (cast(:viewer_id as uuid) is null or core.can_read_entity(t.workspace_id, t.project_id, :viewer_id))""",
        w=workspace_id, id=task_id, viewer_id=viewer_id,
    )


async def list_tasks(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, f: TaskFilters, *,
                     sort: str, after: tuple[Any, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    if sort == "due":
        key_expr, key_type = "coalesce(t.due_date, date '9999-12-31')", "date"
    else:
        key_expr, key_type = "t.position", "double precision"
    return await fetch_all(
        conn,
        _TASK_SELECT + f"""
        where t.workspace_id = :w and core.can_read_entity(t.workspace_id, t.project_id, :viewer_id)
          and (cast(:statuses as text[]) is null or t.status = any(cast(:statuses as text[])))
          and (cast(:assignee as uuid) is null or t.assignee_id = :assignee)
          and (not :unassigned or t.assignee_id is null)
          and (cast(:assigned_by as uuid) is null or t.assigned_by = :assigned_by)
          and (cast(:project as uuid) is null or t.project_id = :project)
          and (not :no_project or t.project_id is null)
          and (cast(:milestone as uuid) is null or t.milestone_id = :milestone)
          and (cast(:priority as text) is null or t.priority = :priority)
          and (cast(:label as text) is null or exists (
                select 1 from tasks.task_label_assignments a join tasks.task_labels l on l.id = a.label_id
                where a.task_id = t.id and lower(l.name) = lower(:label)))
          and (cast(:q as text) is null or t.title ilike '%' || :q || '%' or t.description ilike '%' || :q || '%')
          and (cast(:due_from as date) is null or t.due_date >= :due_from)
          and (cast(:due_to as date) is null or t.due_date <= :due_to)
          and (not :no_due or t.due_date is null)
          and (not :open_only or t.status <> 'done')
          and (not :has_after
               or ({key_expr}, t.id) > (cast(:after_key as {key_type}), cast(:after_id as uuid)))
        order by {key_expr}, t.id
        limit :n""",
        w=workspace_id, viewer_id=viewer_id, statuses=f.statuses, assignee=f.assignee_id, unassigned=f.unassigned,
        assigned_by=f.assigned_by, project=f.project_id, no_project=f.no_project, milestone=f.milestone_id, priority=f.priority,
        label=f.label, q=f.q, due_from=f.due_from, due_to=f.due_to, no_due=f.no_due, open_only=f.open_only,
        has_after=after is not None, after_key=after[0] if after else None, after_id=after[1] if after else None,
        n=limit,
    )


async def column_max(conn: AsyncConnection, workspace_id: uuid.UUID, status: str) -> float:
    return float(await fetch_val(
        conn, "select coalesce(max(position), 0) from tasks.tasks where workspace_id = :w and status = :s",
        w=workspace_id, s=status,
    ))


async def insert_task(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                      milestone_id: uuid.UUID | None, title: str, description: str, status: str, priority: str,
                      due_date: date | None, assignee_id: uuid.UUID | None, created_by: uuid.UUID,
                      completed_at: datetime | None, source_event_id: uuid.UUID | None = None,
                      assigned_by: uuid.UUID | None = None, assigned_at: datetime | None = None,
                      accepted_at: datetime | None = None, started_at: datetime | None = None) -> uuid.UUID | None:
    """Returns the new id, or None when `source_event_id` was already used (idempotent replay)."""
    return await fetch_val(
        conn,
        """insert into tasks.tasks (workspace_id, project_id, milestone_id, title, description, status, priority,
                                    due_date, assignee_id, position, completed_at, source_event_id, created_by,
                                    assigned_by, assigned_at, accepted_at, started_at)
           values (:w, :p, :m, :title, :d, :s, :pr, :due, :a,
                   (select coalesce(max(position), 0) + 1024 from tasks.tasks where workspace_id = :w and status = :s),
                   :c, :src, :u, :ab, :aat, :acc, :st)
           on conflict (source_event_id) do nothing
           returning id""",
        w=workspace_id, p=project_id, m=milestone_id, title=title, d=description, s=status, pr=priority,
        due=due_date, a=assignee_id, c=completed_at, src=source_event_id, u=created_by,
        ab=assigned_by, aat=assigned_at, acc=accepted_at, st=started_at,
    )


_UPDATABLE = {"title", "description", "status", "priority", "due_date", "assignee_id", "milestone_id",
              "completed_at", "position", "assigned_by", "assigned_at", "accepted_at", "started_at",
              "blocked_reason"}


async def update_task(conn: AsyncConnection, task_id: uuid.UUID, fields: dict[str, Any]) -> None:
    cols = [k for k in fields if k in _UPDATABLE]
    if not cols:
        return
    sets = ", ".join(f"{c} = :{c}" for c in cols)
    await execute(conn, f"update tasks.tasks set {sets} where id = :id",  # noqa: S608 - column names whitelisted
                  id=task_id, **{c: fields[c] for c in cols})


async def delete_task(conn: AsyncConnection, task_id: uuid.UUID) -> None:
    await execute(conn, "delete from tasks.tasks where id = :id", id=task_id)


async def position_of(conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID | None) -> float | None:
    if task_id is None:
        return None
    v = await fetch_val(conn, "select position from tasks.tasks where id = :id and workspace_id = :w",
                        id=task_id, w=workspace_id)
    return None if v is None else float(v)


async def renumber_column(conn: AsyncConnection, workspace_id: uuid.UUID, status: str) -> None:
    await execute(
        conn,
        """update tasks.tasks t set position = r.rn * 1024
           from (select id, row_number() over (order by position, id) as rn from tasks.tasks
                 where workspace_id = :w and status = :s) r
           where t.id = r.id""",
        w=workspace_id, s=status,
    )


# --------------------------------------------------------------------------- access helpers
async def can_user_read(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                        user_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select core.can_read_entity(:w, cast(:p as uuid), :u)",
                                w=workspace_id, p=project_id, u=user_id))


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID,
                               project_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, "select id, name, slug from core.projects where id = :p and workspace_id = :w",
                           p=project_id, w=workspace_id)


async def workspace_owner(conn: AsyncConnection, workspace_id: uuid.UUID) -> uuid.UUID | None:
    return await fetch_val(conn, "select owner_id from core.workspaces where id = :w", w=workspace_id)


async def workspace_slug(conn: AsyncConnection, workspace_id: uuid.UUID) -> str | None:
    return await fetch_val(conn, "select slug from core.workspaces where id = :w", w=workspace_id)


async def workspace_timezone(conn: AsyncConnection, workspace_id: uuid.UUID) -> str | None:
    return await fetch_val(
        conn, """select coalesce(w.timezone, u.timezone) from core.workspaces w join core.users u on u.id = w.owner_id
                 where w.id = :w""", w=workspace_id)


async def assignees(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                    q: str | None) -> list[dict[str, Any]]:
    """People who could be assigned a task in this scope (they can read it)."""
    return await fetch_all(
        conn,
        """select distinct u.id, u.display_name, u.avatar_url, u.email from core.users u
           where (u.id in (select user_id from core.workspace_members where workspace_id = :w)
                  or u.id in (select m.user_id from core.organisation_members m
                              join core.workspaces w on w.org_id = m.org_id where w.id = :w)
                  or u.id in (select pm.user_id from core.project_members pm
                              join core.projects p on p.id = pm.project_id where p.workspace_id = :w))
             and core.can_read_entity(:w, cast(:p as uuid), u.id)
             and (cast(:q as text) is null or u.display_name ilike '%' || :q || '%' or u.email ilike '%' || :q || '%')
           order by u.display_name limit 100""",
        w=workspace_id, p=project_id, q=q,
    )


# --------------------------------------------------------------------------- labels
async def list_labels(conn: AsyncConnection, workspace_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(conn, "select id, name, color from tasks.task_labels where workspace_id = :w order by name",
                           w=workspace_id)


async def set_labels(conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID, names: list[str]) -> None:
    await execute(conn, "delete from tasks.task_label_assignments where task_id = :t", t=task_id)
    for name in names:
        label_id = await fetch_val(
            conn,
            """with ins as (
                 insert into tasks.task_labels (workspace_id, name) values (:w, :n)
                 on conflict (workspace_id, lower(name)) do nothing returning id)
               select id from ins union all
               select id from tasks.task_labels where workspace_id = :w and lower(name) = lower(:n) limit 1""",
            w=workspace_id, n=name,
        )
        await execute(conn, """insert into tasks.task_label_assignments (workspace_id, task_id, label_id)
                               values (:w, :t, :l) on conflict do nothing""", w=workspace_id, t=task_id, l=label_id)


# --------------------------------------------------------------------------- subtasks
async def list_subtasks(conn: AsyncConnection, task_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(conn, """select id, task_id, title, done, position from tasks.subtasks
                                    where task_id = :t order by position, id""", t=task_id)


async def insert_subtask(conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID,
                         title: str) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into tasks.subtasks (workspace_id, task_id, title, position)
           values (:w, :t, :title, (select coalesce(max(position), 0) + 1 from tasks.subtasks where task_id = :t))
           returning id, task_id, title, done, position""",
        w=workspace_id, t=task_id, title=title,
    )
    assert row is not None
    return row


async def update_subtask(conn: AsyncConnection, task_id: uuid.UUID, subtask_id: uuid.UUID,
                         fields: dict[str, Any]) -> dict[str, Any] | None:
    cols = [k for k in fields if k in ("title", "done", "position")]
    sets = ", ".join(f"{c} = :{c}" for c in cols) or "title = title"
    return await fetch_one(
        conn,
        f"""update tasks.subtasks set {sets} where id = :id and task_id = :t
            returning id, task_id, title, done, position""",  # noqa: S608 - column names whitelisted
        id=subtask_id, t=task_id, **{c: fields[c] for c in cols},
    )


async def delete_subtask(conn: AsyncConnection, task_id: uuid.UUID, subtask_id: uuid.UUID) -> int:
    return await execute(conn, "delete from tasks.subtasks where id = :id and task_id = :t", id=subtask_id, t=task_id)


# --------------------------------------------------------------------------- comments
async def list_comments(conn: AsyncConnection, task_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select c.id, c.body, c.created_at,
                  jsonb_build_object('id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) as author
           from tasks.task_comments c join core.users u on u.id = c.author_id
           where c.task_id = :t order by c.created_at, c.id""",
        t=task_id,
    )


async def insert_comment(conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID, author_id: uuid.UUID,
                         body: str) -> uuid.UUID:
    return await fetch_val(
        conn, """insert into tasks.task_comments (workspace_id, task_id, author_id, body)
                 values (:w, :t, :a, :b) returning id""", w=workspace_id, t=task_id, a=author_id, b=body)


async def get_comment(conn: AsyncConnection, comment_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        """select c.id, c.body, c.created_at,
                  jsonb_build_object('id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) as author
           from tasks.task_comments c join core.users u on u.id = c.author_id where c.id = :id""",
        id=comment_id,
    )


# --------------------------------------------------------------------------- dependencies
async def dependencies(conn: AsyncConnection, task_id: uuid.UUID, viewer_id: uuid.UUID) -> dict[str, list[dict[str, Any]]]:
    blocked_by = await fetch_all(
        conn,
        """select t.id, t.title, t.status from tasks.task_dependencies d join tasks.tasks t on t.id = d.blocker_id
           where d.blocked_id = :id and core.can_read_entity(t.workspace_id, t.project_id, :v) order by t.title""",
        id=task_id, v=viewer_id,
    )
    blocking = await fetch_all(
        conn,
        """select t.id, t.title, t.status from tasks.task_dependencies d join tasks.tasks t on t.id = d.blocked_id
           where d.blocker_id = :id and core.can_read_entity(t.workspace_id, t.project_id, :v) order by t.title""",
        id=task_id, v=viewer_id,
    )
    return {"blocked_by": blocked_by, "blocking": blocking}


async def would_cycle(conn: AsyncConnection, blocker_id: uuid.UUID, blocked_id: uuid.UUID) -> bool:
    """True if `blocked_id` already (transitively) blocks `blocker_id`."""
    return bool(await fetch_val(
        conn,
        """with recursive chain(id) as (
             select blocked_id from tasks.task_dependencies where blocker_id = :blocked
             union select d.blocked_id from tasks.task_dependencies d join chain c on d.blocker_id = c.id)
           select exists (select 1 from chain where id = :blocker)""",
        blocked=blocked_id, blocker=blocker_id,
    ))


async def add_dependency(conn: AsyncConnection, workspace_id: uuid.UUID, blocker_id: uuid.UUID,
                         blocked_id: uuid.UUID, user_id: uuid.UUID) -> None:
    await execute(conn, """insert into tasks.task_dependencies (workspace_id, blocker_id, blocked_id, created_by)
                           values (:w, :a, :b, :u) on conflict do nothing""",
                  w=workspace_id, a=blocker_id, b=blocked_id, u=user_id)


async def remove_dependency(conn: AsyncConnection, blocker_id: uuid.UUID, blocked_id: uuid.UUID) -> int:
    return await execute(conn, "delete from tasks.task_dependencies where blocker_id = :a and blocked_id = :b",
                         a=blocker_id, b=blocked_id)


# --------------------------------------------------------------------------- milestones
_MILESTONE_SELECT = """
select m.id, m.workspace_id, m.project_id, m.title, m.description, m.due_date, m.completed_at, m.created_at,
       m.updated_at, p.name as project_name, p.slug as project_slug,
       (select count(*) from tasks.tasks t where t.milestone_id = m.id) as total,
       (select count(*) from tasks.tasks t where t.milestone_id = m.id and t.status = 'done') as done
from tasks.milestones m join core.projects p on p.id = m.project_id
"""


async def list_milestones(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                          project_id: uuid.UUID | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        _MILESTONE_SELECT + """
        where m.workspace_id = :w and core.can_read_entity(m.workspace_id, m.project_id, :viewer_id)
          and (cast(:p as uuid) is null or m.project_id = :p)
        order by m.completed_at is not null, m.due_date nulls last, m.created_at""",
        w=workspace_id, viewer_id=viewer_id, p=project_id,
    )


async def get_milestone(conn: AsyncConnection, workspace_id: uuid.UUID, milestone_id: uuid.UUID,
                        viewer_id: uuid.UUID | None) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        _MILESTONE_SELECT + """ where m.workspace_id = :w and m.id = :id
          and (cast(:viewer_id as uuid) is null or core.can_read_entity(m.workspace_id, m.project_id, :viewer_id))""",
        w=workspace_id, id=milestone_id, viewer_id=viewer_id,
    )


async def insert_milestone(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID, title: str,
                           description: str, due_date: date | None, created_by: uuid.UUID) -> uuid.UUID:
    return await fetch_val(
        conn,
        """insert into tasks.milestones (workspace_id, project_id, title, description, due_date, created_by)
           values (:w, :p, :t, :d, :due, :u) returning id""",
        w=workspace_id, p=project_id, t=title, d=description, due=due_date, u=created_by,
    )


async def update_milestone(conn: AsyncConnection, milestone_id: uuid.UUID, fields: dict[str, Any]) -> None:
    cols = [k for k in fields if k in ("title", "description", "due_date", "completed_at")]
    if not cols:
        return
    sets = ", ".join(f"{c} = :{c}" for c in cols)
    await execute(conn, f"update tasks.milestones set {sets} where id = :id",  # noqa: S608 - whitelisted
                  id=milestone_id, **{c: fields[c] for c in cols})


async def delete_milestone(conn: AsyncConnection, milestone_id: uuid.UUID) -> None:
    await execute(conn, "delete from tasks.milestones where id = :id", id=milestone_id)


# --------------------------------------------------------------------------- linkables / search / stats
async def resolve_tasks(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                        viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select t.id, t.workspace_id, t.project_id, t.title, t.status, t.due_date, p.name as project_name
           from tasks.tasks t left join core.projects p on p.id = t.project_id
           where t.workspace_id = :w and t.id = any(:ids)
             and core.can_read_entity(t.workspace_id, t.project_id, :viewer_id)""",
        w=workspace_id, ids=ids, viewer_id=viewer_id,
    )


async def resolve_milestones(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                             viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select m.id, m.workspace_id, m.project_id, m.title, m.completed_at, m.due_date,
                  p.name as project_name, p.slug as project_slug
           from tasks.milestones m join core.projects p on p.id = m.project_id
           where m.workspace_id = :w and m.id = any(:ids)
             and core.can_read_entity(m.workspace_id, m.project_id, :viewer_id)""",
        w=workspace_id, ids=ids, viewer_id=viewer_id,
    )


async def search_tasks(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                       limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select t.id, t.workspace_id, t.project_id, t.title, t.status, t.due_date, p.name as project_name
           from tasks.tasks t left join core.projects p on p.id = t.project_id
           where t.workspace_id = any(:ws) and t.title ilike '%' || :q || '%'
             and core.can_read_entity(t.workspace_id, t.project_id, :viewer_id)
           order by t.status = 'done', t.updated_at desc limit :n""",
        ws=workspace_ids, q=q, viewer_id=viewer_id, n=limit,
    )


async def search_milestones(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                            limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select m.id, m.workspace_id, m.project_id, m.title, m.completed_at, m.due_date,
                  p.name as project_name, p.slug as project_slug
           from tasks.milestones m join core.projects p on p.id = m.project_id
           where m.workspace_id = any(:ws) and m.title ilike '%' || :q || '%'
             and core.can_read_entity(m.workspace_id, m.project_id, :viewer_id)
           order by m.completed_at is not null, m.due_date nulls last limit :n""",
        ws=workspace_ids, q=q, viewer_id=viewer_id, n=limit,
    )


async def project_stats(conn: AsyncConnection, project_ids: list[uuid.UUID], today: date) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select project_id, count(*) as total, count(*) filter (where status = 'done') as done,
                  count(*) filter (where status <> 'done' and due_date < :today) as overdue
           from tasks.tasks where project_id = any(:ids) group by project_id""",
        ids=project_ids, today=today,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    for table in ("task_reminders", "task_activity", "task_dependencies", "task_comments", "subtasks", "task_label_assignments", "tasks",
                  "task_labels", "milestones"):
        await execute(conn, f"delete from tasks.{table} where workspace_id = :w", w=workspace_id)  # noqa: S608


# --------------------------------------------------------------------------- collaboration
async def user_name(conn: AsyncConnection, user_id: uuid.UUID | None) -> str:
    if user_id is None:
        return "Someone"
    return await fetch_val(conn, "select display_name from core.users where id = :u", u=user_id) or "Someone"


async def insert_activity(conn: AsyncConnection, *, workspace_id: uuid.UUID, task_id: uuid.UUID,
                          project_id: uuid.UUID | None, actor_id: uuid.UUID | None, kind: str,
                          from_value: str | None = None, to_value: str | None = None, note: str = "",
                          data: dict[str, Any] | None = None, source_event_id: uuid.UUID | None = None) -> bool:
    """False when `source_event_id` was already recorded (idempotent event replay)."""
    new_id = await fetch_val(
        conn,
        """insert into tasks.task_activity (workspace_id, task_id, project_id, actor_id, kind, from_value, to_value,
                                            note, data, source_event_id)
           values (:w, :t, :p, :a, :k, :f, :to, :n, cast(:d as jsonb), :src)
           on conflict (source_event_id) do nothing returning id""",
        w=workspace_id, t=task_id, p=project_id, a=actor_id, k=kind, f=from_value, to=to_value, n=note[:2000],
        d=as_json(data or {}), src=source_event_id,
    )
    return new_id is not None


async def list_activity(conn: AsyncConnection, task_id: uuid.UUID, limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select a.id, a.kind, a.from_value, a.to_value, a.note, a.data, a.created_at,
                  case when u.id is null then null else jsonb_build_object(
                    'id', u.id, 'display_name', u.display_name, 'avatar_url', u.avatar_url) end as actor
           from tasks.task_activity a left join core.users u on u.id = a.actor_id
           where a.task_id = :t order by a.created_at desc, a.id desc limit :n""",
        t=task_id, n=limit,
    )


async def status_watchers(conn: AsyncConnection, row: dict[str, Any]) -> list[uuid.UUID]:
    """Who hears about status changes: project owner + leads, the creator, the assigner and the assignee —
    only while they can still read the task."""
    return [r["id"] for r in await fetch_all(
        conn,
        """select distinct x.id from (
             select pm.user_id as id from core.project_members pm
              where pm.project_id = cast(:p as uuid) and pm.role in ('owner', 'lead')
             union select owner_id from core.projects where id = cast(:p as uuid)
             union select cast(:c as uuid) union select cast(:ab as uuid) union select cast(:a as uuid)
           ) x where x.id is not null and core.can_read_entity(:w, cast(:p as uuid), x.id)""",
        p=row["project_id"], c=row["created_by"], ab=row.get("assigned_by"), a=row.get("assignee_id"),
        w=row["workspace_id"],
    )]


async def readable_users(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                         user_ids: list[uuid.UUID]) -> list[uuid.UUID]:
    if not user_ids:
        return []
    return [r["id"] for r in await fetch_all(
        conn, """select u.id from core.users u where u.id = any(:ids)
                 and core.can_read_entity(:w, cast(:p as uuid), u.id)""",
        ids=list(set(user_ids)), w=workspace_id, p=project_id,
    )]


async def due_reminder_candidates(conn: AsyncConnection, limit: int) -> list[dict[str, Any]]:
    """Open, assigned tasks due tomorrow or overdue in the workspace's local date, in live workspaces where
    tasks is enabled. Tasks whose assignee already got today's reminder of that kind are left out (overdue
    tasks would otherwise fill the batch forever), and each kind has its own `limit` so a backlog of one
    kind never starves the other."""
    return await fetch_all(
        conn,
        """with local as (
             select w.id as workspace_id, w.slug,
                    (now() at time zone coalesce(nullif(w.timezone, ''), nullif(o.timezone, ''), 'UTC'))::date as today
             from core.workspaces w
             join core.workspace_modules m on m.workspace_id = w.id and m.module_key = 'tasks' and m.enabled
             left join core.users o on o.id = w.owner_id
             where w.deleted_at is null and w.archived_at is null),
           due as (
             select t.id, t.workspace_id, t.project_id, t.title, t.due_date, t.assignee_id, t.assigned_by,
                    l.slug, l.today,
                    case when t.due_date = l.today + 1 then 'due_tomorrow' else 'overdue' end as kind
             from tasks.tasks t join local l on l.workspace_id = t.workspace_id
             where t.status <> 'done' and t.assignee_id is not null and t.due_date is not null
               and (t.due_date = l.today + 1 or t.due_date < l.today)),
           pending as (
             select d.* from due d
             where not exists (select 1 from tasks.task_reminders r
                               where r.task_id = d.id and r.user_id = d.assignee_id and r.kind = d.kind
                                 and r.day = d.today)
               and core.can_read_entity(d.workspace_id, d.project_id, d.assignee_id))
           (select * from pending where kind = 'due_tomorrow' order by workspace_id, due_date, id limit :n)
           union all
           (select * from pending where kind = 'overdue' order by workspace_id, due_date, id limit :n)""",
        n=limit,
    )


async def claim_reminder(conn: AsyncConnection, workspace_id: uuid.UUID, task_id: uuid.UUID, user_id: uuid.UUID,
                         kind: str, day: date) -> bool:
    """True the first time (task, user, kind, day) is claimed — the dedupe for scheduled reminders."""
    return bool(await fetch_val(
        conn,
        """insert into tasks.task_reminders (workspace_id, task_id, user_id, kind, day) values (:w, :t, :u, :k, :d)
           on conflict do nothing returning true""",
        w=workspace_id, t=task_id, u=user_id, k=kind, d=day,
    ))


async def team_summary(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID, today: date,
                       week_start: date, only_user: uuid.UUID | None) -> list[dict[str, Any]]:
    """Per-person workload in a project: project members plus anyone holding a task there."""
    return await fetch_all(
        conn,
        """with people as (
             select pm.user_id from core.project_members pm where pm.project_id = :p
             union select t.assignee_id from tasks.tasks t where t.project_id = :p and t.assignee_id is not null)
           select u.id, u.display_name, u.avatar_url, pm.role,
                  count(t.id) filter (where t.status = 'todo') as todo,
                  count(t.id) filter (where t.status = 'in_progress') as in_progress,
                  count(t.id) filter (where t.status = 'blocked') as blocked,
                  count(t.id) filter (where t.status = 'done') as done,
                  count(t.id) filter (where t.status = 'done' and t.completed_at >= cast(:week as date)) as done_this_week,
                  count(t.id) filter (where t.status <> 'done' and t.due_date < :today) as overdue,
                  count(t.id) filter (where t.status <> 'done' and t.accepted_at is null) as not_accepted,
                  (select max(a.created_at) from tasks.task_activity a
                    where a.project_id = :p and a.actor_id = u.id) as last_activity_at,
                  (select jsonb_build_object('id', c.id, 'title', c.title, 'started_at', c.started_at,
                                             'path', 'tasks?task=' || c.id)
                     from tasks.tasks c where c.project_id = :p and c.assignee_id = u.id and c.status = 'in_progress'
                     order by c.started_at desc nulls last, c.updated_at desc limit 1) as current_task
           from people x join core.users u on u.id = x.user_id
           left join core.project_members pm on pm.project_id = :p and pm.user_id = u.id
           left join tasks.tasks t on t.project_id = :p and t.workspace_id = :w and t.assignee_id = u.id
           where cast(:only as uuid) is null or u.id = :only
           group by u.id, u.display_name, u.avatar_url, pm.role
           order by count(t.id) filter (where t.status <> 'done') desc, u.display_name""",
        p=project_id, w=workspace_id, today=today, week=week_start, only=only_user,
    )


async def unassigned_open(conn: AsyncConnection, project_id: uuid.UUID) -> int:
    return int(await fetch_val(conn, """select count(*) from tasks.tasks
                                        where project_id = :p and assignee_id is null and status <> 'done'""",
                               p=project_id) or 0)


async def task_project(conn: AsyncConnection, task_id: object) -> uuid.UUID | None:
    pid: uuid.UUID | None = await fetch_val(conn, "select project_id from tasks.tasks where id = :t", t=task_id)
    return pid
