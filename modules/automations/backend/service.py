"""Use cases: authorise → validate → repository → audit."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from aayama_api.sdk import (
    ModuleContext,
    NotFound,
    ValidationFailed,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    module_manifests,
    registered_actions,
)

from . import domain, repository
from .events import sample_event
from .schemas import (
    Catalogue,
    CatalogueAction,
    Rule,
    RuleCreate,
    RulePatch,
    Run,
    RunPage,
    TestResult,
    Trigger,
)


def _validate(trigger_type: str, condition: dict[str, Any], action_key: str, action_params: dict[str, Any]) -> None:
    """422 with a precise, human-readable message when the rule JSON is invalid."""
    try:
        domain.validate_trigger(trigger_type)
        domain.validate_condition(condition)
        entry = registered_actions().get(action_key)
        if entry is None:
            raise domain.RuleError("action_key", f"unknown action {action_key!r}")
        domain.validate_params(action_params, entry[1].params_schema)
    except domain.RuleError as exc:
        raise ValidationFailed(str(exc), errors=[{"loc": exc.path.split("."), "msg": exc.message}]) from exc


async def list_rules(ctx: ModuleContext) -> list[Rule]:
    await ctx.ensure("automation.read")
    rows = await repository.list_rules(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id)
    return [Rule.model_validate(r) for r in rows]


async def get_rule(ctx: ModuleContext, rule_id: uuid.UUID) -> Rule:
    await ctx.ensure("automation.read")
    row = await repository.get_rule(ctx.conn, workspace_id=ctx.workspace.id, rule_id=rule_id, viewer_id=ctx.actor.id)
    if row is None:
        raise NotFound("Rule not found")
    return Rule.model_validate(row)


async def create_rule(ctx: ModuleContext, body: RuleCreate) -> Rule:
    await ctx.ensure("automation.manage")
    _validate(body.trigger_type, body.condition, body.action_key, body.action_params)
    rid = await repository.insert_rule(
        ctx.conn, workspace_id=ctx.workspace.id, name=body.name.strip(), enabled=body.enabled,
        trigger_type=body.trigger_type, condition=body.condition, action_key=body.action_key,
        action_params=body.action_params, created_by=ctx.actor.id,
    )
    await ctx.audit("automation.rule_created", "rule", rid, {"name": body.name, "trigger": body.trigger_type,
                                                             "action": body.action_key})
    return await get_rule(ctx, rid)


async def update_rule(ctx: ModuleContext, rule_id: uuid.UUID, body: RulePatch) -> Rule:
    await ctx.ensure("automation.manage")
    current = await get_rule(ctx, rule_id)
    fields = body.model_dump(exclude_unset=True)
    for k in ("name", "enabled", "trigger_type", "condition", "action_key", "action_params"):
        if k in fields and fields[k] is None:
            raise ValidationFailed(f"{k} cannot be null")
    merged = current.model_dump() | fields
    _validate(merged["trigger_type"], merged["condition"], merged["action_key"], merged["action_params"])
    await repository.update_rule(ctx.conn, workspace_id=ctx.workspace.id, rule_id=rule_id, fields=fields)
    if "enabled" in fields and fields["enabled"] != current.enabled:
        await ctx.audit("automation.rule_" + ("enabled" if fields["enabled"] else "disabled"), "rule", rule_id,
                        {"name": current.name})
    return await get_rule(ctx, rule_id)


async def delete_rule(ctx: ModuleContext, rule_id: uuid.UUID) -> None:
    await ctx.ensure("automation.manage")
    current = await get_rule(ctx, rule_id)
    await repository.delete_rule(ctx.conn, workspace_id=ctx.workspace.id, rule_id=rule_id)
    await ctx.audit("automation.rule_deleted", "rule", rule_id, {"name": current.name})


async def _dry_run(ctx: ModuleContext, *, trigger_type: str, condition: dict[str, Any], action_key: str,
                   action_params: dict[str, Any], payload: dict[str, Any], actor_id: uuid.UUID | None) -> TestResult:
    env = sample_event(workspace_id=ctx.workspace.id, actor_id=actor_id or ctx.actor.id, trigger_type=trigger_type,
                       payload=payload)
    matched = domain.evaluate(condition, env)
    params = domain.render(action_params, env)
    reason: str | None = None
    entry = registered_actions().get(action_key)
    if not matched:
        reason = "The condition does not match this sample"
    elif entry is None:
        reason = f"Action {action_key!r} is not available"
    elif not await ctx.module_enabled(entry[0]):
        reason = f"The {entry[0]} module is not enabled in this workspace"
    elif domain.automation_depth(payload) >= domain.MAX_AUTOMATION_DEPTH:
        reason = "The automation depth limit would stop this rule"
    return TestResult(matched=matched, would_run=reason is None, reason=reason, action_key=action_key, params=params)


async def test_rule(ctx: ModuleContext, rule_id: uuid.UUID, payload: dict[str, Any],
                    actor_id: uuid.UUID | None) -> TestResult:
    """Evaluate a saved rule against a sample payload. No side effects."""
    await ctx.ensure("automation.read")
    rule = await get_rule(ctx, rule_id)
    return await _dry_run(ctx, trigger_type=rule.trigger_type, condition=rule.condition, action_key=rule.action_key,
                          action_params=rule.action_params, payload=payload, actor_id=actor_id)


async def dry_run(ctx: ModuleContext, rule: RuleCreate, payload: dict[str, Any],
                  actor_id: uuid.UUID | None) -> TestResult:
    """Evaluate an unsaved rule (the builder's "Test rule" button). No side effects."""
    await ctx.ensure("automation.read")
    _validate(rule.trigger_type, rule.condition, rule.action_key, rule.action_params)
    return await _dry_run(ctx, trigger_type=rule.trigger_type, condition=rule.condition, action_key=rule.action_key,
                          action_params=rule.action_params, payload=payload, actor_id=actor_id)


async def list_runs(ctx: ModuleContext, *, limit: int | None, cursor: str | None, rule_id: uuid.UUID | None,
                    status: str | None) -> RunPage:
    await ctx.ensure("automation.read")
    n = clamp_limit(limit, default=30, maximum=100)
    before = decode_cursor(cursor)
    try:
        bound = (datetime.fromisoformat(before[0]), uuid.UUID(before[1])) if before else None
    except (ValueError, IndexError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_runs(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, limit=n + 1,
                                      before=bound, rule_id=rule_id, status=status)
    items = [Run.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(items[-1].ran_at, items[-1].id) if len(rows) > n else None
    return RunPage(items=items, next_cursor=nxt)


async def catalogue(ctx: ModuleContext) -> Catalogue:
    """Triggers = events emitted by modules enabled here; actions = every registered action."""
    await ctx.ensure("automation.read")
    enabled = await repository.enabled_module_keys(ctx.conn, ctx.workspace.id)
    names = {m.key: m.name for m in module_manifests()}
    triggers: list[Trigger] = []
    seen: set[str] = set()
    for m in module_manifests():
        if m.key not in enabled:
            continue
        for e in m.events_emitted:
            if e not in seen:
                seen.add(e)
                triggers.append(Trigger(key=e, module=m.key, module_name=m.name))
    actions = [
        CatalogueAction(key=key, title=spec.title, module=owner, module_name=names.get(owner, owner),
                        enabled=owner in enabled, params_schema=domain.normalise_schema(spec.params_schema))
        for key, (owner, spec, _h) in sorted(registered_actions().items())
    ]
    return Catalogue(triggers=sorted(triggers, key=lambda t: (t.module_name, t.key)), actions=actions)
