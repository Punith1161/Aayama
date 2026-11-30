from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, check_if_match, etag_of, idempotent, module_context, set_etag

from . import service
from .schemas import Catalogue, DryRunBody, Rule, RuleCreate, RulePatch, RunPage, TestBody, TestResult

router = APIRouter(prefix="/automations")
ctx_dep = module_context("automations")


def _etag(rule: Rule) -> str:
    return etag_of(rule.id, rule.updated_at.isoformat())


@router.get("/rules", response_model=list[Rule])
async def list_rules(ctx: ModuleContext = Depends(ctx_dep)) -> list[Rule]:
    await ctx.ensure("automation.read")
    return await service.list_rules(ctx)


@router.post("/rules", status_code=201, response_model=Rule)
async def create_rule(body: RuleCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Rule:
    await ctx.ensure("automation.manage")
    out: Rule = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_rule(ctx, body))
    return out


@router.post("/dry-run", response_model=TestResult)
async def dry_run(body: DryRunBody, ctx: ModuleContext = Depends(ctx_dep)) -> TestResult:
    await ctx.ensure("automation.read")
    return await service.dry_run(ctx, body.rule, body.payload, body.actor_id)


@router.get("/rules/{rule_id}", response_model=Rule)
async def get_rule(rule_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Rule:
    await ctx.ensure("automation.read")
    rule = await service.get_rule(ctx, rule_id)
    set_etag(response, _etag(rule))
    return rule


@router.patch("/rules/{rule_id}", response_model=Rule)
async def update_rule(rule_id: uuid.UUID, body: RulePatch, request: Request, response: Response,
                      ctx: ModuleContext = Depends(ctx_dep)) -> Rule:
    await ctx.ensure("automation.manage")
    check_if_match(request, _etag(await service.get_rule(ctx, rule_id)))
    rule = await service.update_rule(ctx, rule_id, body)
    set_etag(response, _etag(rule))
    return rule


@router.delete("/rules/{rule_id}", status_code=204)
async def delete_rule(rule_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("automation.manage")
    await service.delete_rule(ctx, rule_id)
    return Response(status_code=204)


@router.post("/rules/{rule_id}/test", response_model=TestResult)
async def test_rule(rule_id: uuid.UUID, body: TestBody, ctx: ModuleContext = Depends(ctx_dep)) -> TestResult:
    await ctx.ensure("automation.read")
    return await service.test_rule(ctx, rule_id, body.payload, body.actor_id)


@router.get("/runs", response_model=RunPage)
async def list_runs(limit: int | None = Query(None, ge=1, le=100), cursor: str | None = None,
                    rule_id: uuid.UUID | None = None, status: Literal["success", "failed", "skipped"] | None = None,
                    ctx: ModuleContext = Depends(ctx_dep)) -> RunPage:
    await ctx.ensure("automation.read")
    return await service.list_runs(ctx, limit=limit, cursor=cursor, rule_id=rule_id, status=status)


@router.get("/catalogue", response_model=Catalogue)
async def catalogue(ctx: ModuleContext = Depends(ctx_dep)) -> Catalogue:
    await ctx.ensure("automation.read")
    return await service.catalogue(ctx)
