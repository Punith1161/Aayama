"""The only place reimbursements SQL lives.

Visibility: `core.can_read_entity(...)` AND (own claim OR, once submitted, a claim the viewer may approve).
The same rule is the RLS policy (`reimbursements.can_see_claim`)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

VISIBLE = """core.can_read_entity(c.workspace_id, c.project_id, :v)
  and reimbursements.can_see_claim(c.workspace_id, c.project_id, c.claimant_id, c.status, :v)"""

# Viewer may decide this claim (not their own, submitted, and manager / project lead).
CAN_APPROVE = """(c.claimant_id <> :v and (core.workspace_role(c.workspace_id, :v) = 'manager'
  or (c.project_id is not null and core.has_project_role(c.project_id, 'lead', :v))))"""

_SELECT = f"""select c.*, cu.display_name as claimant_name, cu.avatar_url as claimant_avatar,
       du.display_name as decider_name, du.avatar_url as decider_avatar, p.name as project_name,
       {CAN_APPROVE} as viewer_can_approve
  from reimbursements.claims c
  join core.users cu on cu.id = c.claimant_id
  left join core.users du on du.id = c.decided_by
  left join core.projects p on p.id = c.project_id"""


async def list_claims(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID, scope: str,
                      status: str | None, before: tuple[datetime, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    scope_sql = {
        "mine": "c.claimant_id = :v",
        "approvals": f"c.status = 'submitted' and {CAN_APPROVE}",
        "payable": "c.status = 'approved'",
        "all": "true",
    }[scope]
    return await fetch_all(
        conn,
        f"""{_SELECT}
           where c.workspace_id = :w and {VISIBLE} and {scope_sql}
             and (cast(:st as text) is null or c.status = cast(:st as text))
             and (cast(:bt as timestamptz) is null
                  or (c.created_at, c.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
           order by c.created_at desc, c.id desc limit :n""",
        w=workspace_id, v=viewer_id, st=status, bt=before[0] if before else None, bi=before[1] if before else None,
        n=limit,
    )


async def get_claim(conn: AsyncConnection, workspace_id: uuid.UUID, claim_id: uuid.UUID,
                    viewer_id: uuid.UUID, *, for_update: bool = False) -> dict[str, Any] | None:
    if for_update:
        await execute(conn, "select 1 from reimbursements.claims where id = :i and workspace_id = :w for update",
                      i=claim_id, w=workspace_id)
    return await fetch_one(conn, f"{_SELECT} where c.id = :i and c.workspace_id = :w and {VISIBLE}",
                           i=claim_id, w=workspace_id, v=viewer_id)


async def insert_claim(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                       claimant_id: uuid.UUID, title: str, amount_minor: int, currency: str, category: str,
                       spent_on: date, notes: str, submitted: bool) -> uuid.UUID:
    cid = await fetch_val(
        conn,
        """insert into reimbursements.claims (workspace_id, project_id, claimant_id, title, amount_minor, currency,
             category, spent_on, notes, status, submitted_at)
           values (:w, :p, :u, :t, :a, :c, :cat, :d, :n, :s, case when :sub then now() end) returning id""",
        w=workspace_id, p=project_id, u=claimant_id, t=title, a=amount_minor, c=currency, cat=category, d=spent_on,
        n=notes, s="submitted" if submitted else "draft", sub=submitted,
    )
    return uuid.UUID(str(cid))


async def update_fields(conn: AsyncConnection, claim_id: uuid.UUID, changes: dict[str, Any]) -> None:
    allowed = {"title", "amount_minor", "currency", "category", "spent_on", "notes", "project_id", "receipt_path",
               "receipt_name", "receipt_mime"}
    cols = [k for k in changes if k in allowed]
    if not cols:
        return
    await execute(conn, f"update reimbursements.claims set {', '.join(f'{c} = :{c}' for c in cols)} where id = :id",
                  id=claim_id, **{c: changes[c] for c in cols})


async def set_status(conn: AsyncConnection, claim_id: uuid.UUID, *, status: str, actor_id: uuid.UUID,
                     note: str | None = None, transaction_id: uuid.UUID | None = None) -> None:
    if status == "submitted":
        sql = """update reimbursements.claims set status = 'submitted', submitted_at = now(), decided_by = null,
                   decided_at = null where id = :i"""
        await execute(conn, sql, i=claim_id)
    elif status in ("approved", "rejected"):
        await execute(conn, """update reimbursements.claims set status = :s, decided_by = :a, decided_at = now(),
                                 decision_note = :n where id = :i""", s=status, a=actor_id, n=note or "", i=claim_id)
    elif status == "paid":
        await execute(conn, """update reimbursements.claims set status = 'paid', paid_by = :a, paid_at = now(),
                                 transaction_id = :t where id = :i""", a=actor_id, t=transaction_id, i=claim_id)


async def delete_claim(conn: AsyncConnection, claim_id: uuid.UUID) -> None:
    await execute(conn, "delete from reimbursements.claims where id = :i", i=claim_id)


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select 1 from core.projects where id = :p and workspace_id = :w",
                                p=project_id, w=workspace_id))


async def approvers(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                    exclude: uuid.UUID) -> list[uuid.UUID]:
    """Explicit members who may approve: workspace managers, plus project leads/owners for project claims."""
    rows = await fetch_all(
        conn,
        """select u from (
             select wm.user_id as u from core.workspace_members wm
              where wm.workspace_id = :w and core.workspace_role(:w, wm.user_id) = 'manager'
             union
             select pm.user_id from core.project_members pm
              where cast(:p as uuid) is not null and pm.project_id = cast(:p as uuid) and pm.role in ('lead', 'owner')
           ) x where u <> :x""",
        w=workspace_id, p=project_id, x=exclude,
    )
    return [r["u"] for r in rows]


async def pending_counts(conn: AsyncConnection, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        f"""select count(*) filter (where c.status = 'submitted' and {CAN_APPROVE})::int as awaiting_my_approval,
                   count(*) filter (where c.status = 'approved')::int as awaiting_payment,
                   count(*) filter (where c.claimant_id = :v and c.status in ('draft','submitted','approved'))::int
                     as my_pending
            from reimbursements.claims c where c.workspace_id = :w and {VISIBLE}""",
        w=workspace_id, v=viewer_id,
    )
    assert row is not None
    totals = await fetch_all(
        conn,
        f"""select c.currency, sum(c.amount_minor)::bigint as total from reimbursements.claims c
            where c.workspace_id = :w and {VISIBLE} and c.claimant_id = :v
              and c.status in ('submitted','approved') group by c.currency order by 2 desc""",
        w=workspace_id, v=viewer_id,
    )
    return {**row, "totals": totals}


async def receipt_paths(conn: AsyncConnection, workspace_id: uuid.UUID) -> list[str]:
    rows = await fetch_all(conn, "select receipt_path from reimbursements.claims where workspace_id = :w "
                                 "and receipt_path is not null", w=workspace_id)
    return [r["receipt_path"] for r in rows]


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from reimbursements.claims where workspace_id = :w", w=workspace_id)
