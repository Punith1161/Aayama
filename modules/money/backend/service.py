"""Money use cases: authorise → repository → events → audit."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    EntitySummary,
    ModuleContext,
    NotFound,
    ValidationFailed,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
    publish,
)

from . import domain, repository
from .schemas import (
    Account,
    AccountCreate,
    AccountUpdate,
    Budget,
    BudgetUpsert,
    Category,
    CategoryCreate,
    CategorySpend,
    Export,
    Meta,
    Summary,
    Totals,
    Transaction,
    TransactionCreate,
    TransactionPage,
    TransactionUpdate,
    TrendPoint,
)


def today_in(tz: str | None) -> date:
    try:
        return datetime.now(ZoneInfo(tz or "UTC")).date()
    except (ZoneInfoNotFoundError, ValueError):
        return datetime.now(ZoneInfo("UTC")).date()


def _month(value: str | None, today: date) -> date:
    try:
        return domain.parse_month(value, today)
    except ValueError as exc:
        raise ValidationFailed("month must look like YYYY-MM") from exc


def tx_path(tx_id: uuid.UUID | str) -> str:
    return f"money?tx={tx_id}"


# ------------------------------------------------------------------ core write path (routes + port + events)
async def record(conn: AsyncConnection, *, workspace_id: uuid.UUID, actor_id: uuid.UUID | None, kind: str,
                 amount_minor: int, currency: str, category: str, occurred_on: date, note: str,
                 source_ref: str | None = None, project_id: uuid.UUID | None = None,
                 account_id: uuid.UUID | None = None, to_account_id: uuid.UUID | None = None,
                 trace_id: str | None = None) -> tuple[uuid.UUID, bool]:
    """Insert a transaction, publish transaction.recorded@1 and check the budget. Idempotent on
    `source_ref`: a repeat returns (existing_id, False) and has no side effects."""
    if kind not in domain.KINDS:
        raise ValidationFailed(f"kind must be one of {', '.join(domain.KINDS)}")
    if isinstance(amount_minor, bool) or not isinstance(amount_minor, int) or amount_minor <= 0:
        raise ValidationFailed("amount_minor must be a positive integer (minor units)")
    try:
        currency = domain.normalise_currency(currency)
    except ValueError as exc:
        raise ValidationFailed(str(exc)) from exc
    if project_id is not None and not await repository.project_in_workspace(conn, workspace_id, project_id):
        project_id = None
    new_id = await repository.insert_transaction(
        conn, workspace_id=workspace_id, project_id=project_id, kind=kind, amount_minor=amount_minor,
        currency=currency, category=category.strip(), account_id=account_id, to_account_id=to_account_id,
        occurred_on=occurred_on, note=note.strip(), source_ref=source_ref, created_by=actor_id,
    )
    if new_id is None:
        assert source_ref is not None
        existing = await repository.id_by_source_ref(conn, workspace_id, source_ref)
        assert existing is not None
        return existing, False
    tx_id = uuid.UUID(str(new_id))
    await publish(conn, "transaction.recorded", {
        "transaction_id": str(tx_id), "title": domain.describe(kind, category, note), "amount_minor": amount_minor,
        "currency": currency, "kind": kind, "category": category, "occurred_on": occurred_on.isoformat(),
        "project_id": str(project_id) if project_id else None, "source_ref": source_ref, "path": tx_path(tx_id),
    }, workspace_id=workspace_id, actor_id=actor_id, trace_id=trace_id)
    if kind == "expense":
        await check_budget(conn, workspace_id, actor_id, category, occurred_on, currency, trace_id)
    return tx_id, True


async def check_budget(conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID | None, category: str,
                       on: date, currency: str, trace_id: str | None = None) -> bool:
    """Emit budget.exceeded@1 the first time spending in (category, month) goes over the budget."""
    b = await repository.budget_for(conn, workspace_id, category, domain.month_start(on), currency)
    if b is None or b["spent_minor"] <= b["amount_minor"] or b["exceeded_at"] is not None:
        return False
    if not await repository.mark_exceeded(conn, b["id"]):
        return False
    month = b["period_month"]
    await publish(conn, "budget.exceeded", {
        "budget_id": str(b["id"]), "title": b["category"], "category": b["category"],
        "period_month": month.isoformat(), "amount_minor": b["amount_minor"], "spent_minor": b["spent_minor"],
        "currency": b["currency"], "path": f"money/budgets?month={month:%Y-%m}",
    }, workspace_id=workspace_id, actor_id=actor_id, trace_id=trace_id)
    return True


# ------------------------------------------------------------------ meta
async def meta(ctx: ModuleContext) -> Meta:
    await ctx.ensure("money.read")
    cats = await repository.list_categories(ctx.conn, ctx.workspace.id, ctx.actor.id)
    accts = await repository.list_accounts(ctx.conn, ctx.workspace.id, ctx.actor.id)
    return Meta(currency=ctx.workspace.currency, today=today_in(ctx.workspace.timezone),
                categories=[Category.model_validate(c) for c in cats],
                accounts=[Account.model_validate(a) for a in accts])


# ------------------------------------------------------------------ transactions
async def list_transactions(ctx: ModuleContext, *, month: str | None, category: str | None, kind: str | None,
                            project_id: uuid.UUID | None, q: str | None, limit: int | None,
                            cursor: str | None) -> TransactionPage:
    await ctx.ensure("money.read", project_id=project_id)
    start = end = None
    if month:
        start = _month(month, today_in(ctx.workspace.timezone))
        end = domain.next_month(start)
    n = clamp_limit(limit, default=50, maximum=200)
    raw = decode_cursor(cursor)
    try:
        before = (date.fromisoformat(raw[0]), uuid.UUID(raw[1])) if raw else None
    except (ValueError, IndexError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    filters: dict[str, Any] = {"start": start, "end": end, "category": category, "kind": kind,
                               "project_id": project_id, "q": q}
    rows = await repository.list_transactions(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id,
                                              before=before, limit=n + 1, **filters)
    items = [Transaction.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(items[-1].occurred_on.isoformat(), items[-1].id) if len(rows) > n else None
    tot = await repository.totals(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, **filters)
    return TransactionPage(items=items, next_cursor=nxt, totals=[Totals.model_validate(t) for t in tot])


async def _load(ctx: ModuleContext, tx_id: uuid.UUID) -> dict[str, Any]:
    row = await repository.get_transaction(ctx.conn, ctx.workspace.id, tx_id, ctx.actor.id)
    if row is None:
        raise NotFound("Transaction not found")
    return row


async def get_transaction(ctx: ModuleContext, tx_id: uuid.UUID) -> Transaction:
    row = await _load(ctx, tx_id)
    await ctx.ensure("money.read", project_id=row["project_id"])
    return Transaction.model_validate(row)


async def _check_accounts(ctx: ModuleContext, currency: str, *account_ids: uuid.UUID | None) -> None:
    for aid in account_ids:
        if aid is None:
            continue
        acc = await repository.get_account(ctx.conn, ctx.workspace.id, aid)
        if acc is None:
            raise ValidationFailed("Account not found in this workspace")
        if acc["currency"].strip() != currency:
            raise ValidationFailed(f"Account {acc['name']} holds {acc['currency']}, not {currency}")


def _check_transfer(kind: str, account_id: uuid.UUID | None, to_account_id: uuid.UUID | None) -> None:
    if kind == "transfer":
        if account_id is None or to_account_id is None:
            raise ValidationFailed("A transfer needs a from and a to account")
        if account_id == to_account_id:
            raise ValidationFailed("Transfer accounts must differ")
    elif to_account_id is not None:
        raise ValidationFailed("Only transfers have a destination account")


async def create_transaction(ctx: ModuleContext, body: TransactionCreate) -> Transaction:
    await ctx.ensure("money.create", project_id=body.project_id)
    if body.project_id and not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, body.project_id):
        raise ValidationFailed("Project not found in this workspace")
    currency = body.currency or ctx.workspace.currency
    _check_transfer(body.kind, body.account_id, body.to_account_id)
    await _check_accounts(ctx, currency, body.account_id, body.to_account_id)
    tx_id, _ = await record(
        ctx.conn, workspace_id=ctx.workspace.id, actor_id=ctx.actor.id, kind=body.kind,
        amount_minor=body.amount_minor, currency=currency, category=body.category,
        occurred_on=body.occurred_on or today_in(ctx.workspace.timezone), note=body.note, project_id=body.project_id,
        account_id=body.account_id, to_account_id=body.to_account_id, trace_id=ctx.trace_id,
    )
    return await get_transaction(ctx, tx_id)


def tx_etag(t: Transaction) -> str:
    return etag_of(t.id, t.updated_at.isoformat())


async def update_transaction(ctx: ModuleContext, tx_id: uuid.UUID, body: TransactionUpdate) -> Transaction:
    row = await _load(ctx, tx_id)
    await ctx.ensure("money.update", project_id=row["project_id"])
    changes = body.model_dump(exclude_unset=True)
    for required in ("kind", "amount_minor", "currency", "occurred_on"):
        if required in changes and changes[required] is None:
            raise ValidationFailed(f"{required} cannot be empty")
    if "category" in changes:
        changes["category"] = (changes["category"] or "").strip()
    if "note" in changes:
        changes["note"] = (changes["note"] or "").strip()
    if changes.get("project_id") and changes["project_id"] != row["project_id"]:
        await ctx.ensure("money.create", project_id=changes["project_id"])
        if not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, changes["project_id"]):
            raise ValidationFailed("Project not found in this workspace")
    merged = {**row, **changes}
    currency = merged["currency"].strip()
    _check_transfer(merged["kind"], merged["account_id"], merged["to_account_id"])
    await _check_accounts(ctx, currency, merged["account_id"], merged["to_account_id"])
    await repository.update_transaction(ctx.conn, tx_id, changes)
    if merged["kind"] == "expense":
        await check_budget(ctx.conn, ctx.workspace.id, ctx.actor.id, merged["category"], merged["occurred_on"],
                           currency, ctx.trace_id)
    return await get_transaction(ctx, tx_id)


async def delete_transaction(ctx: ModuleContext, tx_id: uuid.UUID) -> None:
    row = await _load(ctx, tx_id)
    await ctx.ensure("money.delete", project_id=row["project_id"])
    await repository.delete_transaction(ctx.conn, tx_id)
    await ctx.audit("transaction.deleted", "transaction", tx_id, {
        "kind": row["kind"], "amount_minor": row["amount_minor"], "currency": row["currency"].strip(),
        "category": row["category"], "occurred_on": row["occurred_on"].isoformat(), "source_ref": row["source_ref"],
    })


# ------------------------------------------------------------------ accounts & categories
async def create_account(ctx: ModuleContext, body: AccountCreate) -> Account:
    await ctx.ensure("money.create")
    if await repository.account_name_taken(ctx.conn, ctx.workspace.id, body.name.strip()):
        raise ValidationFailed("An account with this name already exists")
    row = await repository.insert_account(ctx.conn, workspace_id=ctx.workspace.id, name=body.name.strip(),
                                          kind=body.kind, currency=body.currency or ctx.workspace.currency,
                                          created_by=ctx.actor.id)
    return Account.model_validate(row)


async def update_account(ctx: ModuleContext, account_id: uuid.UUID, body: AccountUpdate) -> Account:
    await ctx.ensure("money.update")
    acc = await repository.get_account(ctx.conn, ctx.workspace.id, account_id)
    if acc is None:
        raise NotFound("Account not found")
    if body.name and await repository.account_name_taken(ctx.conn, ctx.workspace.id, body.name.strip(), account_id):
        raise ValidationFailed("An account with this name already exists")
    await repository.update_account(ctx.conn, account_id, name=body.name.strip() if body.name else None,
                                    kind=body.kind, archived=body.archived)
    updated = await repository.get_account(ctx.conn, ctx.workspace.id, account_id)
    return Account.model_validate(updated)


async def delete_account(ctx: ModuleContext, account_id: uuid.UUID) -> None:
    await ctx.ensure("money.delete")
    acc = await repository.get_account(ctx.conn, ctx.workspace.id, account_id)
    if acc is None:
        raise NotFound("Account not found")
    await repository.delete_account(ctx.conn, account_id)
    await ctx.audit("account.deleted", "account", account_id, {"name": acc["name"]})


async def create_category(ctx: ModuleContext, body: CategoryCreate) -> Category:
    await ctx.ensure("money.create")
    row = await repository.insert_category(ctx.conn, workspace_id=ctx.workspace.id, name=body.name.strip(),
                                           kind=body.kind, color=body.color)
    if row is None:
        raise ValidationFailed("That category already exists")
    return Category.model_validate(row)


async def delete_category(ctx: ModuleContext, category_id: uuid.UUID) -> None:
    await ctx.ensure("money.delete")
    if not await repository.delete_category(ctx.conn, ctx.workspace.id, category_id):
        raise NotFound("Category not found")


# ------------------------------------------------------------------ budgets
def _budget(r: dict[str, Any]) -> Budget:
    return Budget(id=r["id"], category=r["category"], period_month=r["period_month"], amount_minor=r["amount_minor"],
                  currency=r["currency"].strip(), spent_minor=r["spent_minor"],
                  percent=domain.budget_percent(r["spent_minor"], r["amount_minor"]),
                  over=r["spent_minor"] > r["amount_minor"], exceeded_at=r["exceeded_at"])


async def list_budgets(ctx: ModuleContext, month: str | None) -> list[Budget]:
    await ctx.ensure("money.read")
    m = _month(month, today_in(ctx.workspace.timezone))
    return [_budget(r) for r in await repository.list_budgets(ctx.conn, ctx.workspace.id, ctx.actor.id, m)]


async def upsert_budget(ctx: ModuleContext, body: BudgetUpsert) -> Budget:
    await ctx.ensure("budget.manage")
    m = _month(body.month, today_in(ctx.workspace.timezone))
    currency = body.currency or ctx.workspace.currency
    bid = await repository.upsert_budget(ctx.conn, workspace_id=ctx.workspace.id, category=body.category.strip(),
                                         month=m, amount_minor=body.amount_minor, currency=currency,
                                         created_by=ctx.actor.id)
    await check_budget(ctx.conn, ctx.workspace.id, ctx.actor.id, body.category.strip(), m, currency, ctx.trace_id)
    for b in await repository.list_budgets(ctx.conn, ctx.workspace.id, ctx.actor.id, m):
        if b["id"] == bid:
            return _budget(b)
    raise NotFound("Budget not found")  # pragma: no cover - just written


async def delete_budget(ctx: ModuleContext, budget_id: uuid.UUID) -> None:
    await ctx.ensure("budget.manage")
    b = await repository.get_budget(ctx.conn, ctx.workspace.id, budget_id)
    if b is None:
        raise NotFound("Budget not found")
    await repository.delete_budget(ctx.conn, budget_id)
    await ctx.audit("budget.deleted", "budget", budget_id, {"category": b["category"],
                                                             "period_month": b["period_month"].isoformat()})


# ------------------------------------------------------------------ summary & export
async def summary(ctx: ModuleContext, month: str | None, months: int = 6) -> Summary:
    await ctx.ensure("money.read")
    today = today_in(ctx.workspace.timezone)
    start = _month(month, today)
    end = domain.next_month(start)
    cur = ctx.workspace.currency
    tot = await repository.totals(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, start=start,
                                  end=end, category=None, kind=None, project_id=None, q=None)
    mine = next((t for t in tot if t["currency"].strip() == cur), None)
    trend_start = domain.months_back(start, max(1, min(months, 24)) - 1)
    rows = {r["month"]: r for r in await repository.monthly_trend(ctx.conn, ctx.workspace.id, ctx.actor.id,
                                                                  trend_start, end, cur)}
    trend: list[TrendPoint] = []
    m = trend_start
    while m < end:
        r = rows.get(m)
        trend.append(TrendPoint(month=m, income_minor=r["income_minor"] if r else 0,
                                expense_minor=r["expense_minor"] if r else 0))
        m = domain.next_month(m)
    spend = await repository.category_spend(ctx.conn, ctx.workspace.id, ctx.actor.id, start, end, cur)
    return Summary(
        month=start, currency=cur, income_minor=mine["income_minor"] if mine else 0,
        expense_minor=mine["expense_minor"] if mine else 0, net_minor=mine["net_minor"] if mine else 0,
        today_expense_minor=await repository.day_expense(ctx.conn, ctx.workspace.id, ctx.actor.id, today, cur),
        by_category=[CategorySpend.model_validate(s) for s in spend], trend=trend,
    )


async def export_month(ctx: ModuleContext, month: str | None) -> Export:
    await ctx.ensure("money.read")
    start = _month(month, today_in(ctx.workspace.timezone))
    rows = await repository.list_transactions(
        ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, start=start, end=domain.next_month(start),
        category=None, kind=None, project_id=None, q=None, before=None, limit=100_000,
    )
    rows.sort(key=lambda r: (r["occurred_on"], str(r["id"])))
    for r in rows:
        r["currency"] = r["currency"].strip()
    return Export(filename=f"money-{start:%Y-%m}.csv", content=domain.to_csv(rows))


# ------------------------------------------------------------------ linkables, search, lifecycle
def _summary(r: dict[str, Any]) -> EntitySummary:
    cur = r["currency"].strip()
    return EntitySummary(
        type="transaction", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
        title=domain.describe(r["kind"], r["category"], r["note"]),
        subtitle=f"{r['kind'].title()} · {domain.format_minor(r['amount_minor'], cur)} · {r['occurred_on']:%d %b %Y}",
        path=tx_path(r["id"]), icon="wallet", status=r["kind"],
    )


async def resolve_transactions(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                               viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_transactions(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                              limit: int) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.search(conn, workspace_ids, q, viewer_id, limit)]


async def on_install(conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID | None) -> None:
    await repository.seed_defaults(conn, workspace_id, actor_id)


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor_id: uuid.UUID | None) -> None:
    await repository.purge(conn, workspace_id)
