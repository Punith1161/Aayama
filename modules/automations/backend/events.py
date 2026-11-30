"""The rule engine: consumes every event ("*") and runs matching rules.

For each enabled rule of the event's workspace whose ``trigger_type`` equals ``ev.key``:

1. evaluate the condition (pure; a non-matching rule leaves no trace in the run log);
2. claim ``(rule_id, event_id)`` in ``rule_runs`` — a re-delivered event finds the claim and is a no-op;
3. skip when the loop-depth limit is reached, the action is unknown (failed) or its module is disabled;
4. run the action inside a SAVEPOINT so a failing action rolls back only its own writes and the
   remaining rules still run; record success / failed with the result or error.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import Event, module_enabled, registered_actions

from . import domain, repository

log = logging.getLogger("aayama.automations")


def event_envelope(ev: Event) -> dict[str, Any]:
    return domain.envelope(id=ev.id, type=ev.type, version=ev.version, occurred_at=ev.occurred_at,
                           workspace_id=ev.workspace_id, actor_id=ev.actor_id, payload=ev.payload)


async def _run_rule(conn: AsyncConnection, ev: Event, rule: dict[str, Any], env: dict[str, Any], depth: int) -> None:
    assert ev.workspace_id is not None
    if not domain.evaluate(rule["condition"] or {}, env):
        return
    run_id = await repository.claim_run(conn, workspace_id=ev.workspace_id, rule_id=rule["id"], event_id=ev.id,
                                        event_type=ev.key)
    if run_id is None:
        return  # already ran for this event (re-delivery)

    async def finish(status: str, result: dict[str, Any] | None = None, error: str | None = None) -> None:
        await repository.finish_run(conn, run_id=run_id, status=status, result=result or {}, error=error)

    if depth >= domain.MAX_AUTOMATION_DEPTH:
        await finish("skipped", {"reason": "depth_limit", "depth": depth},
                     f"Automation chain stopped after {domain.MAX_AUTOMATION_DEPTH} levels")
        return
    entry = registered_actions().get(rule["action_key"])
    if entry is None:
        await finish("failed", error=f"Action {rule['action_key']!r} is not available")
        return
    owner, _spec, handler = entry
    if not await module_enabled(conn, ev.workspace_id, owner):
        await finish("skipped", {"reason": "module_disabled", "module": owner},
                     f"The {owner} module is not enabled in this workspace")
        return
    params = domain.render(rule["action_params"] or {}, env)
    params["_automation_depth"] = depth + 1
    try:
        async with conn.begin_nested():
            result = await handler(conn, ev.workspace_id, params, ev)
    except Exception as exc:  # one failing rule must not break the others
        log.warning("automation action failed", extra={"rule_id": str(rule["id"]), "action": rule["action_key"],
                                                        "event": ev.key, "error": repr(exc)})
        await finish("failed", error=(str(exc) or exc.__class__.__name__)[:2000])
        return
    await finish("success", result if isinstance(result, dict) else {"result": result})


async def on_any_event(conn: AsyncConnection, ev: Event) -> None:
    if ev.workspace_id is None:
        return
    rules = await repository.enabled_rules_for(conn, workspace_id=ev.workspace_id, trigger_type=ev.key)
    if not rules:
        return
    env = event_envelope(ev)
    depth = domain.automation_depth(ev.payload)
    for rule in rules:
        await _run_rule(conn, ev, rule, env, depth)


def sample_event(*, workspace_id: uuid.UUID, actor_id: uuid.UUID | None, trigger_type: str,
                 payload: dict[str, Any]) -> dict[str, Any]:
    """Envelope used for dry runs (no Event row exists)."""
    name, _, ver = trigger_type.partition("@")
    return domain.envelope(id=None, type=name, version=int(ver or 1), occurred_at=datetime.now(UTC),
                           workspace_id=workspace_id, actor_id=actor_id, payload=payload)
