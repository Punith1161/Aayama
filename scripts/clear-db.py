#!/usr/bin/env python3
"""Delete ALL application data from the database in DATABASE_URL, keeping the schema.

Empties every table in the Aayama schemas, removes all auth users (and so every login session),
and re-applies supabase/seed.sql. Run via ./clear.sh, which asks for confirmation first.
"""
import asyncio
import os
import sys
from pathlib import Path

import asyncpg

ROOT = Path(__file__).resolve().parents[1]
APP_SCHEMAS = ("core", "tasks", "calendar", "notes", "documents", "mailbox", "people", "worklogs", "whiteboards",
               "money", "clients", "invoices", "reimbursements", "habits", "automations", "timeline")


async def main() -> int:
    url = os.environ.get("DATABASE_URL", "").replace("postgresql+asyncpg://", "postgresql://", 1)
    if not url:
        print("DATABASE_URL is not set (check .env)", file=sys.stderr)
        return 2
    conn = await asyncpg.connect(url, statement_cache_size=0)
    try:
        tables = await conn.fetch(
            "select schemaname, tablename from pg_tables where schemaname = any($1::text[]) order by 1, 2",
            list(APP_SCHEMAS))
        if not tables:
            print("No Aayama tables found — run supabase/aayama_all.sql first.", file=sys.stderr)
            return 3
        has_auth = await conn.fetchval("select to_regclass('auth.users') is not null")
        async with conn.transaction():
            names = ", ".join(f'"{r["schemaname"]}"."{r["tablename"]}"' for r in tables)
            await conn.execute(f"truncate table {names} restart identity cascade")
            users = 0
            if has_auth:
                users = int(await conn.fetchval("select count(*) from auth.users"))
                await conn.execute("delete from auth.users")   # cascades to sessions, identities, refresh tokens
            seed = ROOT / "supabase" / "seed.sql"
            if seed.exists():
                await conn.execute(seed.read_text())
        print(f"Emptied {len(tables)} tables and removed {users} auth user(s). Schema kept; seed re-applied.")
        return 0
    finally:
        await conn.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
