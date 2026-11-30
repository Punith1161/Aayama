"""The only place automations SQL lives."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import as_json, execute, fetch_all, fetch_one, fetch_val

_RULE_COLS = """r.id, r.workspace_id, r.name, r.enabled, r.trigger_type, r.condition, r.action_key, r.action_params,
                r.created_by, r.created_at, r.updated_at"""


async def list_rules(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_RULE_COLS}, lr.status as last_run_status, lr.ran_at as last_run_at, lr.error as last_run_error
            from automations.rules r
            left join lateral (select x.status, x.ran_at, x.error from automations.rule_runs x
                               where x.rule_id = r.id order by x.ran_at desc, x.id desc limit 1) lr on true
            where r.workspace_id = :w and core.can_read_entity(r.workspace_id, null, :v)
            order by r.created_at desc, r.id desc""",
        w=workspace_id, v=viewer_id,
    )


async def get_rule(conn: AsyncConnection, *, workspace_id: uuid.UUID, rule_id: uuid.UUID,
                   viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_RULE_COLS}, lr.status as last_run_status, lr.ran_at as last_run_at, lr.error as last_run_error
            from automations.rules r
            left join lateral (select x.status, x.ran_at, x.error from automations.rule_runs x
                               where x.rule_id = r.id order by x.ran_at desc, x.id desc limit 1) lr on true
            where r.workspace_id = :w and r.id = :id and core.can_read_entity(r.workspace_id, null, :v)""",
        w=workspace_id, id=rule_id, v=viewer_id,
    )


async def insert_rule(conn: AsyncConnection, *, workspace_id: uuid.UUID, name: str, enabled: bool, trigger_type: str,
                      condition: dict[str, Any], action_key: str, action_params: dict[str, Any],
                      created_by: uuid.UUID) -> uuid.UUID:
    rid = await fetch_val(
        conn,
        """insert into automations.rules (workspace_id, name, enabled, trigger_type, condition, action_key,
             action_params, created_by)
           values (:w, :n, :e, :t, cast(:c as jsonb), :a, cast(:p as jsonb), :u) returning id""",
        w=workspace_id, n=name, e=enabled, t=trigger_type, c=as_json(condition), a=action_key,
        p=as_json(action_params), u=created_by,
    )
    return uuid.UUID(str(rid))


async def update_rule(conn: AsyncConnection, *, workspace_id: uuid.UUID, rule_id: uuid.UUID,
                      fields: dict[str, Any]) -> None:
    sets, params = [], {"w": workspace_id, "id": rule_id}
    for k, v in fields.items():
        if k in ("condition", "action_params"):
            sets.append(f"{k} = cast(:{k} as jsonb)")
            params[k] = as_json(v)
        else:
            sets.append(f"{k} = :{k}")
            params[k] = v
    if not sets:
        return
    await execute(conn, f"update automations.rules set {', '.join(sets)} where workspace_id = :w and id = :id",
                  **params)


async def delete_rule(conn: AsyncConnection, *, workspace_id: uuid.UUID, rule_id: uuid.UUID) -> int:
    return await execute(conn, "delete from automations.rules where workspace_id = :w and id = :id",
                         w=workspace_id, id=rule_id)


async def enabled_rules_for(conn: AsyncConnection, *, workspace_id: uuid.UUID, trigger_type: str) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_RULE_COLS} from automations.rules r
            where r.workspace_id = :w and r.trigger_type = :t and r.enabled
            order by r.created_at, r.id""",
        w=workspace_id, t=trigger_type,
    )


async def claim_run(conn: AsyncConnection, *, workspace_id: uuid.UUID, rule_id: uuid.UUID, event_id: uuid.UUID,
                    event_type: str) -> uuid.UUID | None:
    """Reserve the (rule, event) pair. None means it already ran — re-delivery is a no-op."""
    rid = await fetch_val(
        conn,
        """insert into automations.rule_runs (workspace_id, rule_id, event_id, event_type, status)
           values (:w, :r, :e, :t, 'skipped')
           on conflict (rule_id, event_id) do nothing returning id""",
        w=workspace_id, r=rule_id, e=event_id, t=event_type,
    )
    return uuid.UUID(str(rid)) if rid else None


async def finish_run(conn: AsyncConnection, *, run_id: uuid.UUID, status: str, result: dict[str, Any],
                     error: str | None) -> None:
    await execute(
        conn,
        """update automations.rule_runs set status = :s, result = cast(:r as jsonb), error = :e, ran_at = now()
           where id = :id""",
        s=status, r=as_json(result), e=error, id=run_id,
    )


async def list_runs(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, limit: int,
                    before: tuple[datetime, uuid.UUID] | None, rule_id: uuid.UUID | None,
                    status: str | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select x.id, x.rule_id, r.name as rule_name, x.event_id, x.event_type, x.status, x.result, x.error, x.ran_at
           from automations.rule_runs x join automations.rules r on r.id = x.rule_id
           where x.workspace_id = :w and core.can_read_entity(x.workspace_id, null, :v)
             and (cast(:rid as uuid) is null or x.rule_id = :rid)
             and (cast(:st as text) is null or x.status = :st)
             and (cast(:bt as timestamptz) is null or (x.ran_at, x.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
           order by x.ran_at desc, x.id desc limit :n""",
        w=workspace_id, v=viewer_id, rid=rule_id, st=status,
        bt=before[0] if before else None, bi=before[1] if before else None, n=limit,
    )


async def enabled_module_keys(conn: AsyncConnection, workspace_id: uuid.UUID) -> set[str]:
    rows = await fetch_all(conn, "select module_key from core.workspace_modules where workspace_id = :w and enabled",
                           w=workspace_id)
    return {r["module_key"] for r in rows}


async def workspace_slug(conn: AsyncConnection, workspace_id: uuid.UUID) -> str | None:
    slug = await fetch_val(conn, "select slug from core.workspaces where id = :w", w=workspace_id)
    return str(slug) if slug else None


async def can_read(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                   user_id: uuid.UUID) -> bool:
    """Would `user_id` be allowed to see an entity in this workspace/project?"""
    return bool(await fetch_val(
        conn,
        """select core.can_read_entity(:w, (select p.id from core.projects p
                                               where p.id = cast(:p as uuid) and p.workspace_id = :w), :u)""",
        w=workspace_id, p=project_id, u=user_id,
    ))


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from automations.rule_runs where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from automations.rules where workspace_id = :w", w=workspace_id)
