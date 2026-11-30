"""The only place invoices SQL lives. Never touches another module's schema."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

from .domain import Line, Totals

_COLS = """i.id, i.workspace_id, i.number, i.client_id, i.project_id, i.status, i.issue_date, i.due_date, i.currency,
           i.subtotal_minor, i.tax_minor, i.total_minor, i.notes, i.sent_at, i.paid_on, i.voided_at, i.created_by,
           i.created_at, i.updated_at"""

# "today" for a workspace: its own timezone, else the owner's, else UTC.
_WS_TODAY = """(select (now() at time zone coalesce(w.timezone, u.timezone, 'UTC'))::date
                from core.workspaces w join core.users u on u.id = w.owner_id where w.id = :w)"""


async def workspace_today(conn: AsyncConnection, workspace_id: uuid.UUID) -> date:
    d = await fetch_val(conn, f"select {_WS_TODAY}", w=workspace_id)
    assert isinstance(d, date)
    return d


async def allocate_number(conn: AsyncConnection, workspace_id: uuid.UUID, year: int) -> int:
    """Next sequence number for (workspace, year). The row lock serialises concurrent creates."""
    await execute(conn, """insert into invoices.invoice_counters (workspace_id, year, last_no) values (:w, :y, 0)
                           on conflict (workspace_id, year) do nothing""", w=workspace_id, y=year)
    current = await fetch_val(conn, """select last_no from invoices.invoice_counters
                                       where workspace_id = :w and year = :y for update""", w=workspace_id, y=year)
    nxt = int(current) + 1
    await execute(conn, "update invoices.invoice_counters set last_no = :n where workspace_id = :w and year = :y",
                  n=nxt, w=workspace_id, y=year)
    return nxt


async def insert_invoice(conn: AsyncConnection, *, workspace_id: uuid.UUID, number: str, client_id: uuid.UUID,
                         project_id: uuid.UUID | None, issue_date: date, due_date: date, currency: str, notes: str,
                         totals: Totals, created_by: uuid.UUID) -> uuid.UUID:
    row = await fetch_one(
        conn,
        """insert into invoices.invoices (workspace_id, number, client_id, project_id, issue_date, due_date, currency,
             subtotal_minor, tax_minor, total_minor, notes, created_by)
           values (:w, :num, :c, :p, :idate, :ddate, :cur, :sub, :tax, :tot, :notes, :u) returning id""",
        w=workspace_id, num=number, c=client_id, p=project_id, idate=issue_date, ddate=due_date, cur=currency,
        sub=totals.subtotal_minor, tax=totals.tax_minor, tot=totals.total_minor, notes=notes, u=created_by,
    )
    assert row is not None
    return uuid.UUID(str(row["id"]))


async def replace_items(conn: AsyncConnection, workspace_id: uuid.UUID, invoice_id: uuid.UUID,
                        lines: list[Line]) -> None:
    await execute(conn, "delete from invoices.invoice_items where invoice_id = :i", i=invoice_id)
    for pos, ln in enumerate(lines):
        await execute(
            conn,
            """insert into invoices.invoice_items (workspace_id, invoice_id, position, description, quantity,
                 unit_price_minor, tax_rate_bp, line_total_minor)
               values (:w, :i, :pos, :d, :q, :p, :bp, :lt)""",
            w=workspace_id, i=invoice_id, pos=pos, d=ln.description, q=ln.quantity, p=ln.unit_price_minor,
            bp=ln.tax_rate_bp, lt=ln.line_total_minor,
        )


async def update_fields(conn: AsyncConnection, workspace_id: uuid.UUID, invoice_id: uuid.UUID,
                        fields: dict[str, Any]) -> None:
    allowed = ("client_id", "project_id", "issue_date", "due_date", "currency", "notes", "subtotal_minor",
               "tax_minor", "total_minor")
    params = {k: v for k, v in fields.items() if k in allowed}
    if not params:
        return
    sets = ", ".join(f"{k} = :{k}" for k in params)
    await execute(conn, f"update invoices.invoices set {sets} where workspace_id = :w and id = :i",
                  w=workspace_id, i=invoice_id, **params)


async def set_status(conn: AsyncConnection, workspace_id: uuid.UUID, invoice_id: uuid.UUID, status: str, *,
                     paid_on: date | None = None) -> None:
    await execute(
        conn,
        """update invoices.invoices set status = :s,
             sent_at = case when :s = 'sent' then coalesce(sent_at, now()) else sent_at end,
             paid_on = case when :s = 'paid' then cast(:paid as date) else paid_on end,
             voided_at = case when :s = 'void' then now() else voided_at end
           where workspace_id = :w and id = :i""",
        s=status, paid=paid_on, w=workspace_id, i=invoice_id,
    )


async def delete_invoice(conn: AsyncConnection, workspace_id: uuid.UUID, invoice_id: uuid.UUID) -> int:
    return await execute(conn, "delete from invoices.invoices where workspace_id = :w and id = :i",
                         w=workspace_id, i=invoice_id)


async def get_invoice(conn: AsyncConnection, workspace_id: uuid.UUID, *, invoice_id: uuid.UUID | None = None,
                      number: str | None = None, viewer_id: uuid.UUID | None = None,
                      for_update: bool = False) -> dict[str, Any] | None:
    lock = " for update" if for_update else ""
    return await fetch_one(
        conn,
        f"""select {_COLS} from invoices.invoices i
            where i.workspace_id = :w
              and (cast(:id as uuid) is null or i.id = :id) and (cast(:num as text) is null or i.number = :num)
              and (cast(:v as uuid) is null or core.can_read_entity(i.workspace_id, i.project_id, cast(:v as uuid)))
            {lock}""",
        w=workspace_id, id=invoice_id, num=number, v=viewer_id,
    )


async def list_items(conn: AsyncConnection, invoice_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select id, position, description, quantity, unit_price_minor, tax_rate_bp, line_total_minor
           from invoices.invoice_items where invoice_id = :i order by position""",
        i=invoice_id,
    )


async def list_invoices(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                        statuses: list[str] | None, client_id: uuid.UUID | None, project_id: uuid.UUID | None,
                        before: tuple[datetime, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS} from invoices.invoices i
            where i.workspace_id = :w and core.can_read_entity(i.workspace_id, i.project_id, :v)
              and (cast(:st as text[]) is null or i.status = any(cast(:st as text[])))
              and (cast(:c as uuid) is null or i.client_id = :c)
              and (cast(:p as uuid) is null or i.project_id = :p)
              and (cast(:bt as timestamptz) is null
                   or (i.created_at, i.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
            order by i.created_at desc, i.id desc limit :n""",
        w=workspace_id, v=viewer_id, st=statuses, c=client_id, p=project_id,
        bt=before[0] if before else None, bi=before[1] if before else None, n=limit,
    )


async def totals_by_currency(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select i.currency,
                  coalesce(sum(i.total_minor), 0) as outstanding_minor, count(*) as outstanding_count,
                  coalesce(sum(i.total_minor) filter (where i.status = 'overdue'), 0) as overdue_minor,
                  count(*) filter (where i.status = 'overdue') as overdue_count
           from invoices.invoices i
           where i.workspace_id = :w and i.status in ('sent', 'overdue')
             and core.can_read_entity(i.workspace_id, i.project_id, :v)
           group by i.currency order by i.currency""",
        w=workspace_id, v=viewer_id,
    )


async def needing_attention(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID, today: date,
                            limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS} from invoices.invoices i
            where i.workspace_id = :w and i.status in ('sent', 'overdue') and i.due_date <= :t
              and core.can_read_entity(i.workspace_id, i.project_id, :v)
            order by i.due_date, i.number limit :n""",
        w=workspace_id, v=viewer_id, t=today, n=limit,
    )


async def outstanding_for_client(conn: AsyncConnection, workspace_id: uuid.UUID,
                                 client_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select currency, sum(total_minor) as outstanding_minor,
                  coalesce(sum(total_minor) filter (where status = 'overdue'), 0) as overdue_minor
           from invoices.invoices where workspace_id = :w and client_id = :c and status in ('sent', 'overdue')
           group by currency order by currency""",
        w=workspace_id, c=client_id,
    )


async def project_exists(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select exists(select 1 from core.projects where id = :p and workspace_id = :w)",
                                p=project_id, w=workspace_id))


# ------------------------------------------------------------------ scheduled job
async def flip_overdue(conn: AsyncConnection) -> list[dict[str, Any]]:
    """Every `sent` invoice past due (in its workspace's local date) where Invoices is enabled → `overdue`."""
    return await fetch_all(
        conn,
        f"""update invoices.invoices i set status = 'overdue'
            from core.workspace_modules m, core.workspaces w join core.users u on u.id = w.owner_id
            where m.workspace_id = i.workspace_id and m.module_key = 'invoices' and m.enabled
              and w.id = i.workspace_id and w.deleted_at is null
              and i.status = 'sent'
              and i.due_date < (now() at time zone coalesce(w.timezone, u.timezone, 'UTC'))::date
            returning {_COLS}""",
    )


# ------------------------------------------------------------------ links / search / purge
async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS} from invoices.invoices i
            where i.workspace_id = :w and i.id = any(:ids) and core.can_read_entity(i.workspace_id, i.project_id, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], pattern: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_COLS} from invoices.invoices i
            where i.workspace_id = any(:ws) and core.can_read_entity(i.workspace_id, i.project_id, :v)
              and (i.number ilike :pat or i.notes ilike :pat)
            order by i.created_at desc limit :n""",
        ws=workspace_ids, v=viewer_id, pat=pattern, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from invoices.invoice_items where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from invoices.invoices where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from invoices.invoice_counters where workspace_id = :w", w=workspace_id)
