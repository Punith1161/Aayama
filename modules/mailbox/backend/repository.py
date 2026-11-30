"""The only place mailbox SQL lives.

Visibility: a message is readable by its owner (while a workspace member) or, once linked to a project,
by anyone who can read that project. Both branches go through core.can_read_entity."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

VISIBLE = """((m.owner_id = :v and core.can_read_entity(m.workspace_id, null, :v))
              or (m.project_id is not null and core.can_read_entity(m.workspace_id, m.project_id, :v)))"""
_COLS = """m.id, m.workspace_id, m.account_id, m.owner_id, ou.display_name as owner_name, m.project_id,
           p.name as project_name, m.direction, m.from_address, m.to_addresses, m.subject, m.body_text, m.received_at,
           m.category, m.is_read, (m.owner_id = :v) as is_mine, m.source, m.source_folder, m.created_at,
           m.updated_at"""
_FROM = """mailbox.mail_messages m left join core.users ou on ou.id = m.owner_id
           left join core.projects p on p.id = m.project_id"""


async def can_contribute(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID,
                         user_id: uuid.UUID) -> bool:
    """Same rule as `mail.update` on a project (contributor, or workspace manager), for code without a context."""
    return bool(await fetch_val(
        conn, """select exists (select 1 from core.projects p where p.id = :p and p.workspace_id = :w
                   and core.has_project_role(p.id, 'contributor', :u))""", p=project_id, w=workspace_id, u=user_id))


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select exists (select 1 from core.projects where id = :p and workspace_id = :w)",
                                p=project_id, w=workspace_id))


# --------------------------------------------------------------------------- messages
async def list_messages(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                        project_id: uuid.UUID | None, category: str | None, unread: bool | None, q: str | None,
                        before: tuple[datetime, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    """Without project_id: the viewer's own mailbox. With project_id: messages linked to that project."""
    return await fetch_all(
        conn,
        f"""select {_COLS} from {_FROM}
            where m.workspace_id = :w and {VISIBLE}
              and (case when cast(:p as uuid) is null then m.owner_id = :v else m.project_id = cast(:p as uuid) end)
              and (cast(:c as text) is null or m.category = cast(:c as text))
              and (cast(:u as boolean) is null or m.is_read = not cast(:u as boolean))
              and (cast(:q as text) is null or m.subject ilike '%' || cast(:q as text) || '%'
                   or m.from_address ilike '%' || cast(:q as text) || '%')
              and (cast(:bt as timestamptz) is null
                   or (m.received_at, m.id) < (cast(:bt as timestamptz), cast(:bi as uuid)))
            order by m.received_at desc, m.id desc limit :n""",
        w=workspace_id, v=viewer_id, p=project_id, c=category, u=unread, q=q,
        bt=before[0] if before else None, bi=before[1] if before else None, n=limit,
    )


async def counts(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select m.category, count(*)::int as total, count(*) filter (where not m.is_read)::int as unread
            from mailbox.mail_messages m
            where m.workspace_id = :w and m.owner_id = :v and {VISIBLE}
            group by m.category""",
        w=workspace_id, v=viewer_id,
    )


async def get_message(conn: AsyncConnection, workspace_id: uuid.UUID, mail_id: uuid.UUID,
                      viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn, f"select {_COLS} from {_FROM} where m.id = :id and m.workspace_id = :w and {VISIBLE}",
        id=mail_id, w=workspace_id, v=viewer_id,
    )


async def insert_message(conn: AsyncConnection, *, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                         values: dict[str, Any]) -> uuid.UUID:
    mid = await fetch_val(
        conn,
        """insert into mailbox.mail_messages (workspace_id, owner_id, account_id, project_id, direction, from_address,
             to_addresses, subject, body_text, received_at, category, is_read)
           values (:w, :o, :account_id, :project_id, :direction, :from_address, :to_addresses, :subject, :body_text,
             coalesce(cast(:received_at as timestamptz), now()), :category, :is_read)
           returning id""",
        w=workspace_id, o=owner_id, account_id=values["account_id"], project_id=values["project_id"],
        direction=values["direction"], from_address=values["from_address"], to_addresses=values["to_addresses"],
        subject=values["subject"], body_text=values["body_text"], received_at=values["received_at"],
        category=values["category"], is_read=values["is_read"],
    )
    assert isinstance(mid, uuid.UUID)
    return mid


async def insert_synced(conn: AsyncConnection, *, workspace_id: uuid.UUID, owner_id: uuid.UUID, sync_id: uuid.UUID,
                        source: str, values: dict[str, Any]) -> uuid.UUID | None:
    """Insert a synced message; None when this owner already has it (same Message-ID)."""
    return await fetch_val(
        conn,
        """insert into mailbox.mail_messages (workspace_id, owner_id, project_id, direction, from_address, to_addresses,
             subject, body_text, received_at, category, is_read, source, message_id, external_id, source_folder,
             sync_id)
           values (:w, :o, :project_id, 'inbound', :from_address, :to_addresses, :subject, :body_text, :received_at,
             :category, false, :source, :message_id, :external_id, :source_folder, :sync_id)
           on conflict (workspace_id, owner_id, message_id) where message_id is not null do nothing
           returning id""",
        w=workspace_id, o=owner_id, sync_id=sync_id, source=source, project_id=values.get("project_id"),
        from_address=values["from_address"], to_addresses=values["to_addresses"], subject=values["subject"],
        body_text=values["body_text"], received_at=values["received_at"], category=values["category"],
        message_id=values["message_id"], external_id=values["external_id"], source_folder=values["source_folder"],
    )


async def get_by_message_id(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                            message_id: str) -> dict[str, Any] | None:
    return await fetch_one(
        conn, """select id, project_id, source_folder, subject, category, direction from mailbox.mail_messages
                 where workspace_id = :w and owner_id = :o and message_id = :m""",
        w=workspace_id, o=owner_id, m=message_id)


async def set_project_and_folder(conn: AsyncConnection, mail_id: uuid.UUID, project_id: uuid.UUID | None,
                                 source_folder: str | None) -> None:
    await execute(conn, """update mailbox.mail_messages set project_id = coalesce(:p, project_id),
                             source_folder = coalesce(:f, source_folder) where id = :id""",
                  id=mail_id, p=project_id, f=source_folder)


async def owner_messages_for_rules(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                                   limit: int) -> list[dict[str, Any]]:
    """The owner's most recent messages that rules may still change: in Inbox, or not linked to a project."""
    return await fetch_all(
        conn,
        """select id, project_id, category, direction, from_address, subject, body_text, source_folder
           from mailbox.mail_messages
           where workspace_id = :w and owner_id = :o and (category = 'inbox' or project_id is null)
           order by received_at desc, id desc limit :n""",
        w=workspace_id, o=owner_id, n=limit)


async def update_message(conn: AsyncConnection, mail_id: uuid.UUID, *, category: str, is_read: bool,
                         project_id: uuid.UUID | None) -> None:
    await execute(conn, "update mailbox.mail_messages set category = :c, is_read = :r, project_id = :p where id = :id",
                  id=mail_id, c=category, r=is_read, p=project_id)


async def set_category_project(conn: AsyncConnection, mail_id: uuid.UUID, *, category: str,
                               project_id: uuid.UUID | None) -> None:
    await execute(conn, "update mailbox.mail_messages set category = :c, project_id = :p where id = :id",
                  id=mail_id, c=category, p=project_id)


async def delete_message(conn: AsyncConnection, mail_id: uuid.UUID) -> None:
    await execute(conn, "delete from mailbox.mail_messages where id = :id", id=mail_id)


# --------------------------------------------------------------------------- rules
_RULE_COLS = """r.id, r.field, r.match_type, r.contains, r.category, r.project_id, p.name as project_name, r.position,
                r.created_at"""
_RULE_FROM = "mailbox.category_rules r left join core.projects p on p.id = r.project_id"


async def list_rules(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_RULE_COLS} from {_RULE_FROM}
           where r.workspace_id = :w and r.owner_id = :o and core.can_read_entity(r.workspace_id, null, :o)
           order by r.position, r.created_at, r.id""",
        w=workspace_id, o=owner_id,
    )


async def get_rule(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                   rule_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_RULE_COLS} from {_RULE_FROM}
           where r.id = :id and r.workspace_id = :w and r.owner_id = :o""",
        id=rule_id, w=workspace_id, o=owner_id,
    )


async def insert_rule(conn: AsyncConnection, *, workspace_id: uuid.UUID, owner_id: uuid.UUID, field: str,
                      match_type: str, contains: str, category: str | None, project_id: uuid.UUID | None,
                      position: int) -> uuid.UUID:
    rid = await fetch_val(
        conn,
        """insert into mailbox.category_rules (workspace_id, owner_id, field, match_type, contains, category,
             project_id, position)
           values (:w, :o, :f, :mt, :c, :cat, :p, :pos) returning id""",
        w=workspace_id, o=owner_id, f=field, mt=match_type, c=contains, cat=category, p=project_id, pos=position,
    )
    assert isinstance(rid, uuid.UUID)
    return rid


async def update_rule(conn: AsyncConnection, rule_id: uuid.UUID, *, field: str, match_type: str, contains: str,
                      category: str | None, project_id: uuid.UUID | None, position: int) -> None:
    await execute(conn, """update mailbox.category_rules set field = :f, match_type = :mt, contains = :c,
                             category = :cat, project_id = :p, position = :pos where id = :id""",
                  id=rule_id, f=field, mt=match_type, c=contains, cat=category, p=project_id, pos=position)


async def delete_rule(conn: AsyncConnection, rule_id: uuid.UUID) -> None:
    await execute(conn, "delete from mailbox.category_rules where id = :id", id=rule_id)


# --------------------------------------------------------------------------- accounts
async def list_accounts(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select a.id, a.label, a.address, a.created_at from mailbox.mail_accounts a
           where a.workspace_id = :w and a.owner_id = :o and core.can_read_entity(a.workspace_id, null, :o)
           order by lower(a.label), a.id""",
        w=workspace_id, o=owner_id,
    )


async def account_owned(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                        account_id: uuid.UUID) -> bool:
    return bool(await fetch_val(
        conn, "select exists (select 1 from mailbox.mail_accounts where id = :a and workspace_id = :w and owner_id = :o)",
        a=account_id, w=workspace_id, o=owner_id))


async def insert_account(conn: AsyncConnection, *, workspace_id: uuid.UUID, owner_id: uuid.UUID, label: str,
                         address: str) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into mailbox.mail_accounts (workspace_id, owner_id, label, address) values (:w, :o, :l, :a)
           returning id, label, address, created_at""",
        w=workspace_id, o=owner_id, l=label, a=address,
    )
    assert row is not None
    return row


async def delete_account(conn: AsyncConnection, workspace_id: uuid.UUID, owner_id: uuid.UUID,
                         account_id: uuid.UUID) -> int:
    return await execute(conn, "delete from mailbox.mail_accounts where id = :a and workspace_id = :w and owner_id = :o",
                         a=account_id, w=workspace_id, o=owner_id)


# --------------------------------------------------------------------------- links, search, purge
async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select m.id, m.workspace_id, m.project_id, m.subject, m.from_address, m.category, m.received_at
            from mailbox.mail_messages m
            where m.workspace_id = :w and m.id = any(:ids) and {VISIBLE}""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select m.id, m.workspace_id, m.project_id, m.subject, m.from_address, m.category, m.received_at
            from mailbox.mail_messages m
            where m.workspace_id = any(:ws) and {VISIBLE}
              and (m.subject ilike '%' || :q || '%' or m.from_address ilike '%' || :q || '%')
            order by m.received_at desc limit :n""",
        ws=workspace_ids, q=q, v=viewer_id, n=limit,
    )


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    for table in ("mail_messages", "category_rules", "mail_accounts", "sync_cursors", "sync_configs"):
        await execute(conn, f"delete from mailbox.{table} where workspace_id = :w", w=workspace_id)  # noqa: S608


# --------------------------------------------------------------------------- sync configs + cursors
_SYNC_COLS = """s.id, s.workspace_id, s.provider, s.owner_id, u.display_name as owner_name, s.enabled, s.folders,
                s.lookback_days, s.last_synced_at, s.last_status, s.last_error, s.last_count, s.created_at"""


async def list_sync_configs(conn: AsyncConnection, workspace_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(conn, f"""select {_SYNC_COLS} from mailbox.sync_configs s
                                     left join core.users u on u.id = s.owner_id
                                     where s.workspace_id = :w order by s.provider""", w=workspace_id)


async def get_sync_config(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> dict[str, Any] | None:
    return await fetch_one(conn, f"""select {_SYNC_COLS} from mailbox.sync_configs s
                                     left join core.users u on u.id = s.owner_id
                                     where s.workspace_id = :w and s.provider = :p""", w=workspace_id, p=provider)


async def lock_sync_config(conn: AsyncConnection, sync_id: uuid.UUID) -> bool:
    """Row lock for the duration of a run; False when another run holds it."""
    return await fetch_val(conn, "select id from mailbox.sync_configs where id = :id for update skip locked",
                           id=sync_id) is not None


async def upsert_sync_config(conn: AsyncConnection, *, workspace_id: uuid.UUID, provider: str, owner_id: uuid.UUID,
                             enabled: bool, folders: list[str], lookback_days: int) -> None:
    await execute(conn, """
        insert into mailbox.sync_configs (workspace_id, provider, owner_id, enabled, folders, lookback_days)
        values (:w, :p, :o, :e, :f, :d)
        on conflict (workspace_id, provider) do update set owner_id = excluded.owner_id, enabled = excluded.enabled,
            folders = excluded.folders, lookback_days = excluded.lookback_days""",
        w=workspace_id, p=provider, o=owner_id, e=enabled, f=folders, d=lookback_days)


async def delete_sync_config(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> int:
    return await execute(conn, "delete from mailbox.sync_configs where workspace_id = :w and provider = :p",
                         w=workspace_id, p=provider)


async def record_sync(conn: AsyncConnection, sync_id: uuid.UUID, *, status: str, error: str | None,
                      count: int) -> None:
    await execute(conn, """update mailbox.sync_configs set last_synced_at = now(), last_status = :s, last_error = :e,
                             last_count = :n where id = :id""",
                  id=sync_id, s=status, e=(error or None) and error[:500], n=count)


async def due_sync_configs(conn: AsyncConnection, limit: int) -> list[dict[str, Any]]:
    """Enabled syncs in live workspaces with the mailbox module on, whose owner may still read that mailbox
    (workspace manager, as when it was enabled). Least recently synced first."""
    return await fetch_all(conn, f"""
        select {_SYNC_COLS} from mailbox.sync_configs s
        left join core.users u on u.id = s.owner_id
        join core.workspaces w on w.id = s.workspace_id and w.deleted_at is null and w.archived_at is null
        join core.workspace_modules m on m.workspace_id = s.workspace_id and m.module_key = 'mailbox' and m.enabled
        where s.enabled and core.workspace_role(s.workspace_id, s.owner_id) = 'manager'
        order by s.last_synced_at nulls first limit :n""", n=limit)


async def list_cursors(conn: AsyncConnection, sync_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(conn, """select folder, uidvalidity, last_uid, last_internal_date
                                    from mailbox.sync_cursors where sync_id = :s""", s=sync_id)


async def save_cursor(conn: AsyncConnection, *, workspace_id: uuid.UUID, sync_id: uuid.UUID, folder: str,
                      uidvalidity: int | None, last_uid: int | None, last_internal_date: int | None) -> None:
    await execute(conn, """
        insert into mailbox.sync_cursors (workspace_id, sync_id, folder, uidvalidity, last_uid, last_internal_date)
        values (:w, :s, :f, :uv, :lu, :li)
        on conflict (sync_id, folder) do update set uidvalidity = excluded.uidvalidity, last_uid = excluded.last_uid,
            last_internal_date = excluded.last_internal_date""",
        w=workspace_id, s=sync_id, f=folder, uv=uidvalidity, lu=last_uid, li=last_internal_date)


async def reset_cursors(conn: AsyncConnection, sync_id: uuid.UUID) -> None:
    await execute(conn, "delete from mailbox.sync_cursors where sync_id = :s", s=sync_id)
