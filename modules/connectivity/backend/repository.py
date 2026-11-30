"""The only place connectivity SQL is written."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import as_json, execute, fetch_all, fetch_one

_PUBLIC_COLS = """c.id, c.workspace_id, c.provider, c.status, c.account_email, c.account_name, c.scopes, c.settings,
       c.token_expires_at, c.last_verified_at, c.last_error, c.connected_by, c.created_at, c.updated_at"""


async def list_connections(conn: AsyncConnection, workspace_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(conn, f"""
        select {_PUBLIC_COLS}, u.display_name as connected_by_name
        from connectivity.connections c left join core.users u on u.id = c.connected_by
        where c.workspace_id = :w order by c.provider""", w=workspace_id)


async def get_connection(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str, *,
                         for_update: bool = False) -> dict[str, Any] | None:
    """Includes the sealed `secret`; callers must never return it."""
    lock = " for update" if for_update else ""
    return await fetch_one(conn, f"""select {_PUBLIC_COLS}, c.secret from connectivity.connections c
                                     where c.workspace_id = :w and c.provider = :p{lock}""", w=workspace_id, p=provider)


async def upsert_connection(conn: AsyncConnection, *, workspace_id: uuid.UUID, provider: str, secret: str,
                            account_email: str | None, account_name: str | None, scopes: list[str],
                            settings: dict[str, Any], token_expires_at: datetime | None,
                            connected_by: uuid.UUID) -> None:
    await execute(conn, """
        insert into connectivity.connections (workspace_id, provider, status, account_email, account_name, secret,
            scopes, settings, token_expires_at, last_verified_at, last_error, connected_by)
        values (:w, :p, 'connected', :email, :name, :secret, :scopes, cast(:settings as jsonb), :exp, now(), null, :by)
        on conflict (workspace_id, provider) do update set
            status = 'connected', account_email = excluded.account_email, account_name = excluded.account_name,
            secret = excluded.secret, scopes = excluded.scopes, settings = excluded.settings,
            token_expires_at = excluded.token_expires_at, last_verified_at = now(), last_error = null,
            connected_by = excluded.connected_by""",
        w=workspace_id, p=provider, email=account_email, name=account_name, secret=secret, scopes=scopes,
        settings=as_json(settings), exp=token_expires_at, by=connected_by)


async def update_tokens(conn: AsyncConnection, connection_id: uuid.UUID, *, secret: str,
                        token_expires_at: datetime | None, scopes: list[str] | None) -> None:
    await execute(conn, """update connectivity.connections set secret = :s, token_expires_at = :e,
                               scopes = coalesce(:scopes, scopes) where id = :id""",
                  id=connection_id, s=secret, e=token_expires_at, scopes=scopes)


async def mark_verified(conn: AsyncConnection, connection_id: uuid.UUID, *, account_email: str | None,
                        account_name: str | None, settings: dict[str, Any] | None) -> None:
    await execute(conn, """update connectivity.connections set status = 'connected', last_verified_at = now(),
                               last_error = null, account_email = coalesce(:email, account_email),
                               account_name = coalesce(:name, account_name),
                               settings = settings || cast(:settings as jsonb) where id = :id""",
                  id=connection_id, email=account_email, name=account_name, settings=as_json(settings or {}))


async def mark_error(conn: AsyncConnection, connection_id: uuid.UUID, message: str) -> None:
    await execute(conn, "update connectivity.connections set status = 'error', last_error = :m where id = :id",
                  id=connection_id, m=message[:500])


async def delete_connection(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> int:
    return await execute(conn, "delete from connectivity.connections where workspace_id = :w and provider = :p",
                         w=workspace_id, p=provider)


# --------------------------------------------------------------------------- oauth state
async def insert_state(conn: AsyncConnection, *, workspace_id: uuid.UUID, user_id: uuid.UUID, provider: str,
                       state_hash: str, code_verifier: str, ttl_minutes: int, redirect_uri: str | None = None) -> None:
    await execute(conn, "delete from connectivity.oauth_states where expires_at < now()")
    await execute(conn, """insert into connectivity.oauth_states (workspace_id, user_id, provider, state_hash,
                               code_verifier, expires_at, redirect_uri)
                           values (:w, :u, :p, :h, :v, now() + make_interval(mins => :ttl), :r)""",
                  w=workspace_id, u=user_id, p=provider, h=state_hash, v=code_verifier, ttl=ttl_minutes,
                  r=redirect_uri)


async def take_state(conn: AsyncConnection, state_hash: str) -> dict[str, Any] | None:
    """Single use: the row is deleted whether or not it is still valid."""
    return await fetch_one(conn, """delete from connectivity.oauth_states where state_hash = :h
                                    returning workspace_id, user_id, provider, code_verifier, redirect_uri,
                                              expires_at > now() as fresh""", h=state_hash)


async def mark_needs_reconnect(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str, message: str) -> int:
    return await execute(conn, """update connectivity.connections set status = 'error', last_error = :m
                                  where workspace_id = :w and provider = :p""",
                         w=workspace_id, p=provider, m=message[:500])


# --------------------------------------------------------------------------- app credentials
async def list_app_credentials(conn: AsyncConnection, workspace_id: uuid.UUID) -> list[dict[str, Any]]:
    """Includes the sealed `secret`; callers must never return it."""
    return await fetch_all(conn, """
        select a.provider, a.config, a.secret, a.updated_at, a.updated_by, u.display_name as updated_by_name
        from connectivity.app_credentials a left join core.users u on u.id = a.updated_by
        where a.workspace_id = :w""", w=workspace_id)


async def get_app_credentials(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> dict[str, Any] | None:
    """Includes the sealed `secret`; callers must never return it."""
    return await fetch_one(conn, """select provider, config, secret, updated_at, updated_by
                                    from connectivity.app_credentials where workspace_id = :w and provider = :p""",
                           w=workspace_id, p=provider)


async def upsert_app_credentials(conn: AsyncConnection, *, workspace_id: uuid.UUID, provider: str,
                                 config: dict[str, Any], secret: str | None, updated_by: uuid.UUID) -> None:
    await execute(conn, """
        insert into connectivity.app_credentials (workspace_id, provider, config, secret, updated_by)
        values (:w, :p, cast(:config as jsonb), :secret, :by)
        on conflict (workspace_id, provider) do update set
            config = excluded.config, secret = excluded.secret, updated_by = excluded.updated_by""",
        w=workspace_id, p=provider, config=as_json(config), secret=secret, by=updated_by)


async def delete_app_credentials(conn: AsyncConnection, workspace_id: uuid.UUID, provider: str) -> int:
    return await execute(conn, "delete from connectivity.app_credentials where workspace_id = :w and provider = :p",
                         w=workspace_id, p=provider)


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from connectivity.app_credentials where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from connectivity.oauth_states where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from connectivity.connections where workspace_id = :w", w=workspace_id)
