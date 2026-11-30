"""Slug generation, reservation, and redirect history (ADR-0005)."""

from __future__ import annotations

import re
import secrets
import unicodedata
import uuid

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.db import execute, fetch_one, fetch_val

RESERVED = frozenset({
    "api", "login", "logout", "join", "settings", "admin", "static", "today", "account", "new",
    "onboarding", "o", "w", "auth", "help", "_next",
})
_SUFFIX_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"


def slugify(value: str, max_len: int = 48) -> str:
    value = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode()
    value = re.sub(r"[^a-zA-Z0-9]+", "-", value).strip("-").lower()
    value = re.sub(r"-{2,}", "-", value)[:max_len].strip("-")
    return value or "untitled"


def is_valid_slug(value: str) -> bool:
    return bool(re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", value)) and value not in RESERVED and len(value) <= 64


async def unique_global_slug(conn: AsyncConnection, table: str, base: str) -> str:
    """Organisation/workspace slugs: globally unique, numeric suffix on conflict."""
    assert table in ("core.organisations", "core.workspaces")
    base = slugify(base)
    if base in RESERVED:
        base = f"{base}-space"
    candidate, n = base, 1
    while await fetch_val(conn, f"select 1 from {table} where slug = :s", s=candidate) or \
            await fetch_val(conn, "select 1 from core.slug_redirects where old_slug = :s and parent_id is null "
                                  "and entity_type = :t", s=candidate,
                            t="organisation" if table == "core.organisations" else "workspace"):
        n += 1
        candidate = f"{base}-{n}"
    return candidate


async def unique_child_slug(conn: AsyncConnection, table: str, parent_col: str, parent_id: uuid.UUID,
                            base: str, exclude_id: uuid.UUID | None = None) -> str:
    """Project/note slugs: unique within the parent; 4-char suffix on conflict."""
    base = slugify(base)
    candidate = base
    for _ in range(20):
        exists = await fetch_val(
            conn,
            f"select 1 from {table} where {parent_col} = :p and slug = :s and (cast(:x as uuid) is null or id <> :x)",
            p=parent_id, s=candidate, x=exclude_id,
        )
        if not exists:
            return candidate
        candidate = f"{base}-{''.join(secrets.choice(_SUFFIX_ALPHABET) for _ in range(4))}"
    raise RuntimeError("could not allocate a unique slug")


async def record_redirect(conn: AsyncConnection, entity_type: str, entity_id: uuid.UUID, old_slug: str,
                          parent_id: uuid.UUID | None = None) -> None:
    await execute(
        conn,
        """insert into core.slug_redirects (entity_type, parent_id, old_slug, entity_id)
           values (:t, :p, :s, :e) on conflict do nothing""",
        t=entity_type, p=parent_id, s=old_slug, e=entity_id,
    )


async def resolve_redirect(conn: AsyncConnection, entity_type: str, old_slug: str,
                           parent_id: uuid.UUID | None = None) -> uuid.UUID | None:
    row = await fetch_one(
        conn,
        """select entity_id from core.slug_redirects where entity_type = :t and old_slug = :s
           and coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)
               = coalesce(cast(:p as uuid), '00000000-0000-0000-0000-000000000000'::uuid)""",
        t=entity_type, s=old_slug, p=parent_id,
    )
    return row["entity_id"] if row else None
