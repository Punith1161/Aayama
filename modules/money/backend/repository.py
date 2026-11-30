"""The only place money SQL lives. Every read filters with core.can_read_entity."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

from . import domain

_SIGNED = "case t.kind when 'income' then t.amount_minor when 'expense' then -t.amount_minor else 0 end"


def _filters(*, start: date | None, end: date | None, category: str | None, kind: str | None,
             project_id: uuid.UUID | None, q: str | None,
             payment_method: str | None = None) -> tuple[str, dict[str, Any]]:
    sql = """t.workspace_id = :w and core.can_read_entity(t.workspace_id, t.project_id, :v)
      and (cast(:d0 as date) is null or t.occurred_on >= cast(:d0 as date))
      and (cast(:d1 as date) is null or t.occurred_on < cast(:d1 as date))
      and (cast(:cat as text) is null or t.category = cast(:cat as text))
      and (cast(:kind as text) is null or t.kind = cast(:kind as text))
      and (cast(:pid as uuid) is null or t.project_id = cast(:pid as uuid))
      and (cast(:pm as text) is null or t.payment_method = cast(:pm as text))
      and (cast(:q as text) is null or t.note ilike cast(:q as text) or t.category ilike cast(:q as text))"""
    return sql, {"d0": start, "d1": end, "cat": category or None, "kind": kind or None, "pid": project_id,
                 "q": f"%{q}%" if q else None, "pm": payment_method or None}


# ------------------------------------------------------------------ transactions
async def list_transactions(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                            start: date | None, end: date | None, category: str | None, kind: str | None,
                            project_id: uuid.UUID | None, q: str | None, before: tuple[date, uuid.UUID] | None,
                            limit: int, payment_method: str | None = None) -> list[dict[str, Any]]:
    where, params = _filters(start=start, end=end, category=category, kind=kind, project_id=project_id, q=q,
                             payment_method=payment_method)
    return await fetch_all(
        conn,
        f"""with f as (
              select t.*, a.name as account_name,
                     sum({_SIGNED}) over (partition by t.currency order by t.occurred_on, t.id
                                          rows unbounded preceding)::bigint as running_net_minor
              from money.transactions t left join money.accounts a on a.id = t.account_id
              where {where})
            select * from f
            where cast(:bd as date) is null or (occurred_on, id) < (cast(:bd as date), cast(:bi as uuid))
            order by occurred_on desc, id desc limit :n""",
        w=workspace_id, v=viewer_id, bd=before[0] if before else None, bi=before[1] if before else None, n=limit,
        **params,
    )


async def totals(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, start: date | None,
                 end: date | None, category: str | None, kind: str | None, project_id: uuid.UUID | None,
                 q: str | None, payment_method: str | None = None) -> list[dict[str, Any]]:
    where, params = _filters(start=start, end=end, category=category, kind=kind, project_id=project_id, q=q,
                             payment_method=payment_method)
    return await fetch_all(
        conn,
        f"""select t.currency,
                   coalesce(sum(t.amount_minor) filter (where t.kind = 'income'), 0)::bigint as income_minor,
                   coalesce(sum(t.amount_minor) filter (where t.kind = 'expense'), 0)::bigint as expense_minor,
                   coalesce(sum({_SIGNED}), 0)::bigint as net_minor, count(*)::int as count
            from money.transactions t where {where}
            group by t.currency order by count(*) desc""",
        w=workspace_id, v=viewer_id, **params,
    )


async def get_transaction(conn: AsyncConnection, workspace_id: uuid.UUID, tx_id: uuid.UUID,
                          viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        """select t.*, a.name as account_name from money.transactions t
           left join money.accounts a on a.id = t.account_id
           where t.id = :i and t.workspace_id = :w and core.can_read_entity(t.workspace_id, t.project_id, :v)""",
        i=tx_id, w=workspace_id, v=viewer_id,
    )


async def insert_transaction(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                             kind: str, amount_minor: int, currency: str, category: str,
                             account_id: uuid.UUID | None, to_account_id: uuid.UUID | None, occurred_on: date,
                             note: str, source_ref: str | None, created_by: uuid.UUID | None,
                             payment_method: str = "other") -> uuid.UUID | None:
    """Returns the new id, or None when `source_ref` already exists in this workspace (idempotent import)."""
    return await fetch_val(
        conn,
        """insert into money.transactions (workspace_id, project_id, kind, amount_minor, currency, category,
             account_id, to_account_id, occurred_on, note, source_ref, created_by, payment_method)
           values (:w, :p, :k, :a, :c, :cat, :acc, :to, :d, :n, :s, :u, :pm)
           on conflict (workspace_id, source_ref) do nothing returning id""",
        w=workspace_id, p=project_id, k=kind, a=amount_minor, c=currency, cat=category, acc=account_id,
        to=to_account_id, d=occurred_on, n=note, s=source_ref, u=created_by, pm=payment_method,
    )


async def id_by_source_ref(conn: AsyncConnection, workspace_id: uuid.UUID, source_ref: str) -> uuid.UUID | None:
    return await fetch_val(conn, "select id from money.transactions where workspace_id = :w and source_ref = :s",
                           w=workspace_id, s=source_ref)


async def update_transaction(conn: AsyncConnection, tx_id: uuid.UUID, changes: dict[str, Any]) -> None:
    allowed = {"kind", "amount_minor", "currency", "category", "account_id", "to_account_id", "occurred_on", "note",
               "project_id", "payment_method"}
    cols = [k for k in changes if k in allowed]
    if not cols:
        return
    sets = ", ".join(f"{c} = :{c}" for c in cols)
    await execute(conn, f"update money.transactions set {sets} where id = :id", id=tx_id,
                  **{c: changes[c] for c in cols})


async def delete_transaction(conn: AsyncConnection, tx_id: uuid.UUID) -> None:
    await execute(conn, "delete from money.transactions where id = :i", i=tx_id)


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select 1 from core.projects where id = :p and workspace_id = :w",
                                p=project_id, w=workspace_id))


# ------------------------------------------------------------------ accounts & categories
async def list_accounts(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select id, name, kind, currency, archived_at from money.accounts
           where workspace_id = :w and core.can_read_entity(workspace_id, null, :v)
           order by archived_at nulls first, lower(name)""",
        w=workspace_id, v=viewer_id,
    )


async def get_account(conn: AsyncConnection, workspace_id: uuid.UUID, account_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, "select * from money.accounts where id = :i and workspace_id = :w",
                           i=account_id, w=workspace_id)


async def insert_account(conn: AsyncConnection, *, workspace_id: uuid.UUID, name: str, kind: str, currency: str,
                         created_by: uuid.UUID | None) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into money.accounts (workspace_id, name, kind, currency, created_by) values (:w, :n, :k, :c, :u)
           returning id, name, kind, currency, archived_at""",
        w=workspace_id, n=name, k=kind, c=currency, u=created_by,
    )
    assert row is not None
    return row


async def update_account(conn: AsyncConnection, account_id: uuid.UUID, *, name: str | None, kind: str | None,
                         archived: bool | None) -> None:
    await execute(
        conn,
        """update money.accounts set name = coalesce(cast(:n as text), name), kind = coalesce(cast(:k as text), kind),
             archived_at = case when cast(:ar as boolean) is null then archived_at
                                when cast(:ar as boolean) then coalesce(archived_at, now()) else null end
           where id = :i""",
        i=account_id, n=name, k=kind, ar=archived,
    )


async def delete_account(conn: AsyncConnection, account_id: uuid.UUID) -> None:
    await execute(conn, "delete from money.accounts where id = :i", i=account_id)


async def account_name_taken(conn: AsyncConnection, workspace_id: uuid.UUID, name: str,
                             exclude: uuid.UUID | None = None) -> bool:
    return bool(await fetch_val(
        conn, "select 1 from money.accounts where workspace_id = :w and lower(name) = lower(:n) "
              "and (cast(:x as uuid) is null or id <> cast(:x as uuid))", w=workspace_id, n=name, x=exclude))


async def list_categories(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select id, name, kind, color from money.categories
           where workspace_id = :w and core.can_read_entity(workspace_id, null, :v) order by kind, lower(name)""",
        w=workspace_id, v=viewer_id,
    )


async def insert_category(conn: AsyncConnection, *, workspace_id: uuid.UUID, name: str, kind: str,
                          color: str) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        """insert into money.categories (workspace_id, name, kind, color) values (:w, :n, :k, :c)
           on conflict do nothing returning id, name, kind, color""",
        w=workspace_id, n=name, k=kind, c=color,
    )


async def delete_category(conn: AsyncConnection, workspace_id: uuid.UUID, category_id: uuid.UUID) -> int:
    return await execute(conn, "delete from money.categories where id = :i and workspace_id = :w",
                         i=category_id, w=workspace_id)


async def seed_defaults(conn: AsyncConnection, workspace_id: uuid.UUID, actor_id: uuid.UUID | None) -> None:
    for name, kind, color in domain.DEFAULT_CATEGORIES:
        await insert_category(conn, workspace_id=workspace_id, name=name, kind=kind, color=color)
    await execute(
        conn,
        """insert into money.accounts (workspace_id, name, kind, currency, created_by)
           select w.id, 'Cash', 'cash', coalesce(w.currency, u.currency, 'INR'), :a
           from core.workspaces w left join core.users u on u.id = w.owner_id
           where w.id = :w and not exists (select 1 from money.accounts x where x.workspace_id = w.id)""",
        w=workspace_id, a=actor_id,
    )


# ------------------------------------------------------------------ budgets
async def list_budgets(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                       month: date) -> list[dict[str, Any]]:
    """Budgets with what the viewer can see spent against them (same category, month and currency)."""
    return await fetch_all(
        conn,
        """select b.id, b.category, b.period_month, b.amount_minor, b.currency, b.exceeded_at,
                  coalesce((select sum(t.amount_minor) from money.transactions t
                            where t.workspace_id = b.workspace_id and t.kind = 'expense'
                              and t.category = b.category and t.currency = b.currency
                              and t.occurred_on >= b.period_month
                              and t.occurred_on < (b.period_month + interval '1 month')
                              and core.can_read_entity(t.workspace_id, t.project_id, :v)), 0)::bigint as spent_minor
           from money.budgets b
           where b.workspace_id = :w and b.period_month = :m and core.can_read_entity(b.workspace_id, null, :v)
           order by lower(b.category)""",
        w=workspace_id, v=viewer_id, m=month,
    )


async def get_budget(conn: AsyncConnection, workspace_id: uuid.UUID, budget_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, "select * from money.budgets where id = :i and workspace_id = :w",
                           i=budget_id, w=workspace_id)


async def upsert_budget(conn: AsyncConnection, *, workspace_id: uuid.UUID, category: str, month: date,
                        amount_minor: int, currency: str, created_by: uuid.UUID) -> uuid.UUID:
    """Changing the amount or currency re-arms the exceeded notification."""
    bid = await fetch_val(
        conn,
        """insert into money.budgets (workspace_id, category, period_month, amount_minor, currency, created_by)
           values (:w, :c, :m, :a, :cur, :u)
           on conflict (workspace_id, category, period_month) do update
             set amount_minor = excluded.amount_minor, currency = excluded.currency,
                 exceeded_at = case when money.budgets.amount_minor = excluded.amount_minor
                                     and money.budgets.currency = excluded.currency
                                    then money.budgets.exceeded_at end
           returning id""",
        w=workspace_id, c=category, m=month, a=amount_minor, cur=currency, u=created_by,
    )
    return uuid.UUID(str(bid))


async def delete_budget(conn: AsyncConnection, budget_id: uuid.UUID) -> None:
    await execute(conn, "delete from money.budgets where id = :i", i=budget_id)


async def budget_for(conn: AsyncConnection, workspace_id: uuid.UUID, category: str, month: date,
                     currency: str) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        """select b.*, coalesce((select sum(t.amount_minor) from money.transactions t
                                 where t.workspace_id = b.workspace_id and t.kind = 'expense'
                                   and t.category = b.category and t.currency = b.currency
                                   and t.occurred_on >= b.period_month
                                   and t.occurred_on < (b.period_month + interval '1 month')), 0)::bigint as spent_minor
           from money.budgets b
           where b.workspace_id = :w and b.category = :c and b.period_month = :m and b.currency = :cur""",
        w=workspace_id, c=category, m=month, cur=currency,
    )


async def mark_exceeded(conn: AsyncConnection, budget_id: uuid.UUID) -> bool:
    """Atomically flips exceeded_at once; True only for the caller that flipped it."""
    return bool(await execute(conn, "update money.budgets set exceeded_at = now() where id = :i and exceeded_at is null",
                              i=budget_id))


# ------------------------------------------------------------------ summaries
async def category_spend(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, start: date,
                         end: date, currency: str) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select coalesce(nullif(t.category, ''), 'Uncategorised') as category, sum(t.amount_minor)::bigint as amount_minor
           from money.transactions t
           where t.workspace_id = :w and core.can_read_entity(t.workspace_id, t.project_id, :v)
             and t.kind = 'expense' and t.currency = :c and t.occurred_on >= :d0 and t.occurred_on < :d1
           group by 1 order by 2 desc""",
        w=workspace_id, v=viewer_id, c=currency, d0=start, d1=end,
    )


async def monthly_trend(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, start: date,
                        end: date, currency: str) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select date_trunc('month', t.occurred_on)::date as month,
                  coalesce(sum(t.amount_minor) filter (where t.kind = 'income'), 0)::bigint as income_minor,
                  coalesce(sum(t.amount_minor) filter (where t.kind = 'expense'), 0)::bigint as expense_minor
           from money.transactions t
           where t.workspace_id = :w and core.can_read_entity(t.workspace_id, t.project_id, :v)
             and t.currency = :c and t.occurred_on >= :d0 and t.occurred_on < :d1
           group by 1 order by 1""",
        w=workspace_id, v=viewer_id, c=currency, d0=start, d1=end,
    )


async def day_expense(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, day: date,
                      currency: str) -> int:
    return int(await fetch_val(
        conn,
        """select coalesce(sum(t.amount_minor), 0)::bigint from money.transactions t
           where t.workspace_id = :w and core.can_read_entity(t.workspace_id, t.project_id, :v)
             and t.kind = 'expense' and t.currency = :c and t.occurred_on = :d""",
        w=workspace_id, v=viewer_id, c=currency, d=day,
    ) or 0)


# ------------------------------------------------------------------ expense tracker
_EXPENSE_SCOPE = """t.workspace_id = :w and core.can_read_entity(t.workspace_id, t.project_id, :v)
      and t.kind = 'expense' and t.occurred_on >= :d0 and t.occurred_on < :d1
      and (cast(:cat as text) is null or t.category = cast(:cat as text))
      and (cast(:pm as text) is null or t.payment_method = cast(:pm as text))"""


async def expense_breakdown(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, start: date,
                            end: date, currency: str, category: str | None,
                            payment_method: str | None) -> list[dict[str, Any]]:
    """Expenses in [start, end) in one currency, grouped by (day, category, payment method)."""
    return await fetch_all(
        conn,
        f"""select t.occurred_on, coalesce(nullif(t.category, ''), 'Uncategorised') as category, t.payment_method,
                   sum(t.amount_minor)::bigint as amount_minor, count(*)::int as count
            from money.transactions t
            where {_EXPENSE_SCOPE} and t.currency = :c
            group by 1, 2, 3""",
        w=workspace_id, v=viewer_id, d0=start, d1=end, c=currency, cat=category or None, pm=payment_method or None,
    )


async def expense_by_month(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, start: date,
                           end: date, currency: str, category: str | None,
                           payment_method: str | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select date_trunc('month', t.occurred_on)::date as month, sum(t.amount_minor)::bigint as amount_minor,
                   count(*)::int as count
            from money.transactions t
            where {_EXPENSE_SCOPE} and t.currency = :c
            group by 1 order by 1""",
        w=workspace_id, v=viewer_id, d0=start, d1=end, c=currency, cat=category or None, pm=payment_method or None,
    )


async def expense_by_day(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, start: date,
                         end: date, currency: str, category: str | None,
                         payment_method: str | None) -> dict[date, int]:
    rows = await fetch_all(
        conn,
        f"""select t.occurred_on, sum(t.amount_minor)::bigint as amount_minor
            from money.transactions t
            where {_EXPENSE_SCOPE} and t.currency = :c
            group by 1""",
        w=workspace_id, v=viewer_id, d0=start, d1=end, c=currency, cat=category or None, pm=payment_method or None,
    )
    return {r["occurred_on"]: int(r["amount_minor"]) for r in rows}


async def expense_other_currency_count(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                                       start: date, end: date, currency: str, category: str | None,
                                       payment_method: str | None) -> int:
    return int(await fetch_val(
        conn,
        f"select count(*)::int from money.transactions t where {_EXPENSE_SCOPE} and t.currency <> :c",
        w=workspace_id, v=viewer_id, d0=start, d1=end, c=currency, cat=category or None, pm=payment_method or None,
    ) or 0)


# ------------------------------------------------------------------ linkables, search, purge
async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select t.id, t.workspace_id, t.project_id, t.kind, t.amount_minor, t.currency, t.category, t.note,
                  t.occurred_on from money.transactions t
           where t.workspace_id = :w and t.id = any(:ids) and core.can_read_entity(t.workspace_id, t.project_id, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select t.id, t.workspace_id, t.project_id, t.kind, t.amount_minor, t.currency, t.category, t.note,
                  t.occurred_on from money.transactions t
           where t.workspace_id = any(:ws) and (t.note ilike :q or t.category ilike :q)
             and core.can_read_entity(t.workspace_id, t.project_id, :v)
           order by t.occurred_on desc, t.id desc limit :n""",
        ws=workspace_ids, q=f"%{q}%", v=viewer_id, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    for table in ("transactions", "budgets", "categories", "accounts"):
        await execute(conn, f"delete from money.{table} where workspace_id = :w", w=workspace_id)
