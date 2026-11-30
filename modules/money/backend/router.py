from __future__ import annotations

import uuid
from datetime import date
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, check_if_match, idempotent, module_context, set_etag

from . import service
from .schemas import (
    Account,
    AccountCreate,
    AccountUpdate,
    Budget,
    BudgetUpsert,
    Category,
    CategoryCreate,
    ExpenseStats,
    Export,
    Meta,
    PaymentMethod,
    Summary,
    Transaction,
    TransactionCreate,
    TransactionPage,
    TransactionUpdate,
)

router = APIRouter()
ctx_dep = module_context("money")


@router.get("/money/meta", response_model=Meta)
async def meta(ctx: ModuleContext = Depends(ctx_dep)) -> Meta:
    return await service.meta(ctx)


# ------------------------------------------------------------------ transactions
@router.get("/money/transactions", response_model=TransactionPage)
async def list_transactions(
    month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"), category: str | None = None,
    kind: Literal["income", "expense", "transfer"] | None = None, project_id: uuid.UUID | None = None,
    q: str | None = Query(None, max_length=100), limit: int | None = Query(None, ge=1, le=200),
    cursor: str | None = None, date_from: date | None = Query(None, alias="from"),
    date_to: date | None = Query(None, alias="to"), payment_method: PaymentMethod | None = None,
    ctx: ModuleContext = Depends(ctx_dep),
) -> TransactionPage:
    return await service.list_transactions(ctx, month=month, category=category, kind=kind, project_id=project_id,
                                           q=q, limit=limit, cursor=cursor, date_from=date_from, date_to=date_to,
                                           payment_method=payment_method)


@router.get("/money/expenses/stats", response_model=ExpenseStats)
async def expense_stats(
    date_from: date | None = Query(None, alias="from"), date_to: date | None = Query(None, alias="to"),
    category: str | None = Query(None, max_length=40), payment_method: PaymentMethod | None = None,
    months: int = Query(6, ge=6, le=12), ctx: ModuleContext = Depends(ctx_dep),
) -> ExpenseStats:
    """Expense analytics in the workspace currency: totals, by day/week/category/payment method, monthly trend."""
    await ctx.ensure("money.read")
    return await service.expense_stats(ctx, date_from=date_from, date_to=date_to, category=category,
                                       payment_method=payment_method, months=months)


@router.post("/money/transactions", status_code=201)
async def create_transaction(body: TransactionCreate, request: Request,
                             ctx: ModuleContext = Depends(ctx_dep)) -> Any:
    await ctx.ensure("money.create", project_id=body.project_id)
    return await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_transaction(ctx, body))


@router.get("/money/transactions/{tx_id}", response_model=Transaction)
async def get_transaction(tx_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Transaction:
    t = await service.get_transaction(ctx, tx_id)
    set_etag(response, service.tx_etag(t))
    return t


@router.patch("/money/transactions/{tx_id}", response_model=Transaction)
async def update_transaction(tx_id: uuid.UUID, body: TransactionUpdate, request: Request, response: Response,
                             ctx: ModuleContext = Depends(ctx_dep)) -> Transaction:
    current = await service.get_transaction(ctx, tx_id)
    await ctx.ensure("money.update", project_id=current.project_id)
    check_if_match(request, service.tx_etag(current))
    t = await service.update_transaction(ctx, tx_id, body)
    set_etag(response, service.tx_etag(t))
    return t


@router.delete("/money/transactions/{tx_id}", status_code=204)
async def delete_transaction(tx_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("money.read")
    await service.delete_transaction(ctx, tx_id)
    return Response(status_code=204)


# ------------------------------------------------------------------ accounts & categories
@router.post("/money/accounts", status_code=201, response_model=Account)
async def create_account(body: AccountCreate, ctx: ModuleContext = Depends(ctx_dep)) -> Account:
    await ctx.ensure("money.create")
    return await service.create_account(ctx, body)


@router.patch("/money/accounts/{account_id}", response_model=Account)
async def update_account(account_id: uuid.UUID, body: AccountUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Account:
    await ctx.ensure("money.update")
    return await service.update_account(ctx, account_id, body)


@router.delete("/money/accounts/{account_id}", status_code=204)
async def delete_account(account_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("money.delete")
    await service.delete_account(ctx, account_id)
    return Response(status_code=204)


@router.post("/money/categories", status_code=201, response_model=Category)
async def create_category(body: CategoryCreate, ctx: ModuleContext = Depends(ctx_dep)) -> Category:
    await ctx.ensure("money.create")
    return await service.create_category(ctx, body)


@router.delete("/money/categories/{category_id}", status_code=204)
async def delete_category(category_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("money.delete")
    await service.delete_category(ctx, category_id)
    return Response(status_code=204)


# ------------------------------------------------------------------ budgets
@router.get("/money/budgets", response_model=list[Budget])
async def list_budgets(month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
                       ctx: ModuleContext = Depends(ctx_dep)) -> list[Budget]:
    await ctx.ensure("money.read")
    return await service.list_budgets(ctx, month)


@router.put("/money/budgets", response_model=Budget)
async def upsert_budget(body: BudgetUpsert, ctx: ModuleContext = Depends(ctx_dep)) -> Budget:
    await ctx.ensure("budget.manage")
    return await service.upsert_budget(ctx, body)


@router.delete("/money/budgets/{budget_id}", status_code=204)
async def delete_budget(budget_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("budget.manage")
    await service.delete_budget(ctx, budget_id)
    return Response(status_code=204)


# ------------------------------------------------------------------ insights
@router.get("/money/summary", response_model=Summary)
async def summary(month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"), months: int = Query(6, ge=1, le=24),
                  ctx: ModuleContext = Depends(ctx_dep)) -> Summary:
    await ctx.ensure("money.read")
    return await service.summary(ctx, month, months)


@router.get("/money/export", response_model=Export)
async def export(month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
                 ctx: ModuleContext = Depends(ctx_dep)) -> Export:
    """CSV of one month, returned as JSON {filename, content} so the authenticated client can save it."""
    await ctx.ensure("money.read")
    return await service.export_month(ctx, month)
