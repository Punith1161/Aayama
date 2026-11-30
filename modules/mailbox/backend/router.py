from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, idempotent, module_context

from . import service
from .schemas import (
    Account,
    AccountCreate,
    Category,
    Counts,
    Message,
    MessageCreate,
    MessagePage,
    MessageUpdate,
    Rule,
    RuleCreate,
    RuleUpdate,
)

router = APIRouter()
ctx_dep = module_context("mailbox")


# --------------------------------------------------------------------------- messages
@router.get("/mailbox/messages", response_model=MessagePage)
async def list_messages(
    project_id: uuid.UUID | None = None, category: Category | None = None, unread: bool | None = None,
    q: str | None = Query(None, max_length=200), cursor: str | None = None,
    limit: int | None = Query(None, ge=1, le=100), ctx: ModuleContext = Depends(ctx_dep),
) -> MessagePage:
    await ctx.ensure("mail.read", project_id=project_id)
    return await service.list_messages(ctx, project_id=project_id, category=category, unread=unread, q=q,
                                       cursor=cursor, limit=limit)


@router.get("/mailbox/counts", response_model=Counts)
async def counts(ctx: ModuleContext = Depends(ctx_dep)) -> Counts:
    await ctx.ensure("mail.read")
    return await service.counts(ctx)


@router.post("/mailbox/messages", status_code=201, response_model=Message)
async def log_message(body: MessageCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Message:
    await ctx.ensure("mail.create", project_id=body.project_id)
    result = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.log_message(ctx, body))
    return Message.model_validate(result)


@router.get("/mailbox/messages/{mail_id}", response_model=Message)
async def get_message(mail_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Message:
    await ctx.ensure("mail.read")
    return await service.get_message(ctx, mail_id)


@router.patch("/mailbox/messages/{mail_id}", response_model=Message)
async def update_message(mail_id: uuid.UUID, body: MessageUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Message:
    await ctx.ensure("mail.update")
    return await service.update_message(ctx, mail_id, body)


@router.delete("/mailbox/messages/{mail_id}", status_code=204)
async def delete_message(mail_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("mail.delete")
    await service.delete_message(ctx, mail_id)
    return Response(status_code=204)


# --------------------------------------------------------------------------- rules
@router.get("/mailbox/rules", response_model=list[Rule])
async def list_rules(ctx: ModuleContext = Depends(ctx_dep)) -> list[Rule]:
    await ctx.ensure("mail.read")
    return await service.list_rules(ctx)


@router.post("/mailbox/rules", status_code=201, response_model=Rule)
async def create_rule(body: RuleCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Rule:
    await ctx.ensure("mail.create")
    result = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_rule(ctx, body))
    return Rule.model_validate(result)


@router.patch("/mailbox/rules/{rule_id}", response_model=Rule)
async def update_rule(rule_id: uuid.UUID, body: RuleUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Rule:
    await ctx.ensure("mail.update")
    return await service.update_rule(ctx, rule_id, body)


@router.delete("/mailbox/rules/{rule_id}", status_code=204)
async def delete_rule(rule_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("mail.delete")
    await service.delete_rule(ctx, rule_id)
    return Response(status_code=204)


# --------------------------------------------------------------------------- accounts
@router.get("/mailbox/accounts", response_model=list[Account])
async def list_accounts(ctx: ModuleContext = Depends(ctx_dep)) -> list[Account]:
    await ctx.ensure("mail.read")
    return await service.list_accounts(ctx)


@router.post("/mailbox/accounts", status_code=201, response_model=Account)
async def create_account(body: AccountCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Account:
    await ctx.ensure("mail.create")
    result = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_account(ctx, body))
    return Account.model_validate(result)


@router.delete("/mailbox/accounts/{account_id}", status_code=204)
async def delete_account(account_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("mail.delete")
    await service.delete_account(ctx, account_id)
    return Response(status_code=204)
