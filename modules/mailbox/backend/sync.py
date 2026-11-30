"""Account sync use cases: settings, folder listing, manual "Sync now" and the scheduled job.

Synced mail belongs to the user who enabled sync for the workspace connection (private to them unless a
rule — or they — link it to a project). Credentials come from the connectivity port and never leave the
server. Enabling or running sync reads a workspace mailbox, so it needs `connectivity.manage` (managers)."""

from __future__ import annotations

import logging
import re
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import Conflict, DomainError, ModuleContext, NotFound, ValidationFailed, get_registry, publish

from . import domain, fetchers, repository
from .fetchers import Cursor, SyncFailed
from .schemas import SyncAccount, SyncConfig, SyncConfigIn, SyncFolder, SyncRunOut

log = logging.getLogger(__name__)

PROVIDERS: dict[str, str] = {"gmail": "Gmail", "hostinger_mail": "Hostinger Mail"}
INBOX = "INBOX"
JOB_EVERY_MINUTES = 10
JOB_MAX_ACCOUNTS = 10
JOB_DEADLINE_SECONDS = 240
_BAD_FOLDER = re.compile(r"[\x00-\x1f\x7f]")


def _provider(provider: str) -> str:
    if provider not in PROVIDERS:
        raise NotFound("Unknown mail provider")
    return provider


def _connectivity(ctx_or_none: ModuleContext | None = None) -> Any:
    port = ctx_or_none.port("connectivity") if ctx_or_none else get_registry().get_port("connectivity")
    if port is None or not hasattr(port, "mail_access"):
        raise Conflict("Connectivity is not available on this server")
    return port


def _config_out(row: dict[str, Any], viewer: uuid.UUID) -> SyncConfig:
    return SyncConfig(enabled=row["enabled"], owner_id=row["owner_id"], owner_name=row.get("owner_name"),
                      is_mine=row["owner_id"] == viewer, folders=list(row["folders"] or []),
                      lookback_days=row["lookback_days"], last_synced_at=row["last_synced_at"],
                      last_status=row["last_status"], last_error=row["last_error"], last_count=row["last_count"])


async def _can_manage(ctx: ModuleContext) -> bool:
    return bool(await ctx.can("connectivity.manage") and await ctx.can("mail.create"))


async def _ensure_manage(ctx: ModuleContext) -> None:
    await ctx.ensure("mail.create")
    await ctx.ensure("connectivity.manage")


async def _account(ctx: ModuleContext, provider: str, row: dict[str, Any] | None, can_manage: bool) -> SyncAccount:
    port = _connectivity(ctx)
    info = await port.connection(ctx.conn, ctx.workspace.id, provider)
    return SyncAccount(provider=provider, name=PROVIDERS[provider], connected=info is not None,
                       connection_status=info.status if info else None,
                       account_email=info.account_email if info else None, can_manage=can_manage,
                       sync=_config_out(row, ctx.actor.id) if row else None)


async def list_accounts(ctx: ModuleContext) -> list[SyncAccount]:
    rows = {r["provider"]: r for r in await repository.list_sync_configs(ctx.conn, ctx.workspace.id)}
    can_manage = await _can_manage(ctx)
    return [await _account(ctx, p, rows.get(p), can_manage) for p in PROVIDERS]


def _clean_folders(folders: list[str]) -> list[str]:
    out: list[str] = []
    for f in folders:
        name = f.strip()
        if not name or name.upper() == INBOX:
            continue
        if len(name) > 300 or _BAD_FOLDER.search(name):
            raise ValidationFailed(f"“{name[:40]}” is not a valid folder name")
        if name.lower() not in {x.lower() for x in out}:
            out.append(name)
    return out


async def configure(ctx: ModuleContext, provider: str, body: SyncConfigIn) -> SyncAccount:
    _provider(provider)
    await _ensure_manage(ctx)
    info = await _connectivity(ctx).connection(ctx.conn, ctx.workspace.id, provider)
    if info is None:
        raise Conflict(f"Connect {PROVIDERS[provider]} in Settings → Connectivity first")
    existing = await repository.get_sync_config(ctx.conn, ctx.workspace.id, provider)
    if existing and existing["enabled"] and existing["owner_id"] != ctx.actor.id:
        raise Conflict(f"{existing.get('owner_name') or 'Someone else'} already syncs this account into their "
                       "mailbox. Turn their sync off first")
    folders = _clean_folders(body.folders)
    await repository.upsert_sync_config(ctx.conn, workspace_id=ctx.workspace.id, provider=provider,
                                        owner_id=ctx.actor.id, enabled=body.enabled, folders=folders,
                                        lookback_days=body.lookback_days)
    row = await repository.get_sync_config(ctx.conn, ctx.workspace.id, provider)
    assert row is not None
    if existing is not None and existing["owner_id"] != ctx.actor.id:
        await repository.reset_cursors(ctx.conn, row["id"])     # new owner: start from the look-back window
    if existing is None or existing["enabled"] != body.enabled or existing["owner_id"] != ctx.actor.id:
        await ctx.audit("mailbox.sync_enabled" if body.enabled else "mailbox.sync_disabled", "mail_sync", row["id"],
                        {"provider": provider, "account": info.account_email})
    return await _account(ctx, provider, row, True)


async def remove(ctx: ModuleContext, provider: str) -> None:
    _provider(provider)
    await _ensure_manage(ctx)
    row = await repository.get_sync_config(ctx.conn, ctx.workspace.id, provider)
    if row is None:
        raise NotFound("Sync is not set up for this account")
    await repository.delete_sync_config(ctx.conn, ctx.workspace.id, provider)
    await ctx.audit("mailbox.sync_removed", "mail_sync", row["id"], {"provider": provider})


async def folders(ctx: ModuleContext, provider: str) -> list[SyncFolder]:
    _provider(provider)
    await _ensure_manage(ctx)
    try:
        access = await _connectivity(ctx).mail_access(ctx.conn, ctx.workspace.id, provider)
        if provider == "gmail":
            labels = await fetchers.gmail_labels(access)
            hidden = {"SPAM", "TRASH", "DRAFT", "CHAT", "UNREAD"}
            return [SyncFolder(name=x["name"], system=x["type"] == "system") for x in labels
                    if x["id"] not in hidden and not x["id"].startswith("CATEGORY_")]
        names = await fetchers.imap_folders(access)
        return [SyncFolder(name=n, system=n.upper() == INBOX) for n in names]
    except SyncFailed as exc:
        raise ValidationFailed(str(exc)) from exc


# --------------------------------------------------------------------------- running
async def _can_route(conn: AsyncConnection, cache: dict[uuid.UUID, bool], workspace_id: uuid.UUID,
                     project_id: uuid.UUID, owner_id: uuid.UUID) -> bool:
    if project_id not in cache:
        cache[project_id] = await repository.can_contribute(conn, workspace_id, project_id, owner_id)
    return cache[project_id]


async def sync_one(conn: AsyncConnection, cfg: dict[str, Any], port: Any) -> tuple[bool, str, int, int, int]:
    """Fetch new mail for one sync config and file it. Returns (ok, message, fetched, inserted, routed).
    Provider failures are recorded on the config and returned, never raised."""
    ws, owner, provider = cfg["workspace_id"], cfg["owner_id"], cfg["provider"]
    folder_list = [INBOX, *list(cfg["folders"] or [])]
    cursors = {r["folder"]: Cursor(uidvalidity=r["uidvalidity"], last_uid=r["last_uid"],
                                   last_internal_date=r["last_internal_date"])
               for r in await repository.list_cursors(conn, cfg["id"])}
    since = datetime.now(UTC) - timedelta(days=int(cfg["lookback_days"]))
    try:
        access = await port.mail_access(conn, ws, provider)
        if provider == "gmail":
            results = await fetchers.gmail_sync(access, folder_list, cursors, since)
        else:
            results = await fetchers.imap_sync(access, folder_list, cursors, since)
    except (SyncFailed, DomainError) as exc:
        message = str(exc)
        await repository.record_sync(conn, cfg["id"], status="error", error=message, count=0)
        return False, message, 0, 0, 0

    rules = await repository.list_rules(conn, ws, owner)
    cache: dict[uuid.UUID, bool] = {}
    fetched = inserted = routed = 0
    for res in results:
        for pm in res.messages:
            fetched += 1
            values = pm.as_values()
            rule = domain.matching_rule(rules, values)
            values["category"] = str(rule["category"]) if rule else domain.DEFAULT_CATEGORY
            prule = domain.matching_project_rule(rules, values)
            project_id = prule["project_id"] if prule and await _can_route(conn, cache, ws, prule["project_id"],
                                                                            owner) else None
            values["project_id"] = project_id
            mid = await repository.insert_synced(conn, workspace_id=ws, owner_id=owner, sync_id=cfg["id"],
                                                 source=provider, values=values)
            if mid is None:
                # Already stored (e.g. the same message in INBOX and a client folder): a folder rule may
                # still route it if it isn't linked yet.
                existing = await repository.get_by_message_id(conn, ws, owner, pm.message_id)
                if existing and existing["project_id"] is None and project_id is not None:
                    await repository.set_project_and_folder(conn, existing["id"], project_id, pm.source_folder)
                    routed += 1
                    await publish(conn, "mail.logged", domain.public_payload(
                        existing["id"], subject=existing["subject"], project_id=project_id, owner_id=owner,
                        direction=existing["direction"], category=existing["category"], source=provider,
                        routed_by_rule=str(prule["id"]) if prule else None),
                        workspace_id=ws, actor_id=owner)
                continue
            inserted += 1
            if project_id is not None:
                routed += 1
                # Only routed mail goes on the (project) timeline; private synced mail would flood it.
                await publish(conn, "mail.logged", domain.public_payload(
                    mid, subject=pm.subject, project_id=project_id, owner_id=owner, direction="inbound",
                    category=values["category"], source=provider, routed_by_rule=str(prule["id"]) if prule else None),
                    workspace_id=ws, actor_id=owner)
        if res.error is None or res.messages:
            await repository.save_cursor(conn, workspace_id=ws, sync_id=cfg["id"], folder=res.folder,
                                         uidvalidity=res.cursor.uidvalidity, last_uid=res.cursor.last_uid,
                                         last_internal_date=res.cursor.last_internal_date)
    errors = [r.error for r in results if r.error]
    more = any(r.more for r in results)
    await repository.record_sync(conn, cfg["id"], status="error" if errors else "ok",
                                 error="; ".join(errors) if errors else None, count=inserted)
    parts = [f"{inserted} new message{'s' if inserted != 1 else ''}"]
    if routed:
        parts.append(f"{routed} filed to projects")
    if more:
        parts.append("more to fetch on the next sync")
    message = ", ".join(parts) + (f". {'; '.join(errors)}" if errors else "")
    return not errors, message, fetched, inserted, routed


async def run_now(ctx: ModuleContext, provider: str) -> SyncRunOut:
    _provider(provider)
    await _ensure_manage(ctx)
    cfg = await repository.get_sync_config(ctx.conn, ctx.workspace.id, provider)
    if cfg is None or not cfg["enabled"]:
        raise Conflict(f"Turn on sync for {PROVIDERS[provider]} first")
    if not await repository.lock_sync_config(ctx.conn, cfg["id"]):
        raise Conflict("A sync is already running for this account. Try again in a minute")
    ok, message, fetched, inserted, routed = await sync_one(ctx.conn, cfg, _connectivity(ctx))
    row = await repository.get_sync_config(ctx.conn, ctx.workspace.id, provider)
    return SyncRunOut(ok=ok, message=message, fetched=fetched, inserted=inserted, routed=routed,
                      account=await _account(ctx, provider, row, True))


async def sync_job(conn: AsyncConnection) -> int:
    """Scheduled every ~10 minutes: sync enabled accounts, least recently synced first, each in a savepoint
    so one broken account never blocks the others. Returns messages inserted."""
    port = get_registry().get_port("connectivity")
    if port is None or not hasattr(port, "mail_access"):
        return 0
    started = time.monotonic()
    total = 0
    for cfg in await repository.due_sync_configs(conn, JOB_MAX_ACCOUNTS):
        if time.monotonic() - started > JOB_DEADLINE_SECONDS:
            break
        try:
            async with conn.begin_nested():
                if not await repository.lock_sync_config(conn, cfg["id"]):
                    continue
                _, _, _, inserted, _ = await sync_one(conn, cfg, port)
                total += inserted
        except Exception:
            log.exception("mailbox: sync failed", extra={"provider": cfg["provider"]})
            async with conn.begin_nested():
                await repository.record_sync(conn, cfg["id"], status="error",
                                             error="Sync failed unexpectedly. It will be retried", count=0)
    return total
