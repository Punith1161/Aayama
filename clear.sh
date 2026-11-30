#!/usr/bin/env bash
# Resets Aayama to a fresh install:
#   1. deletes ALL data in the database (tables emptied, every user removed; schema is kept)
#   2. deletes local build/cache/log leftovers
#   3. tells you how to clear this browser's cookies (open /clear)
#
# Usage: ./clear.sh            -> asks you to type a confirmation first
#        ./clear.sh --deps     -> also deletes node_modules and the Python .venv (slow reinstall)
#        ./clear.sh --local    -> only the local leftovers; does NOT touch the database
set -euo pipefail
cd "$(dirname "$0")"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
info() { echo -e "${GREEN}==>${NC} $*"; }
warn() { echo -e "${YELLOW}!!${NC} $*"; }
die()  { echo -e "${RED}xx${NC} $*" >&2; exit 1; }

DEPS=0; LOCAL_ONLY=0
for a in "$@"; do
  case "$a" in
    --deps) DEPS=1 ;;
    --local) LOCAL_ONLY=1 ;;
    -h|--help) sed -n 2,10p "$0"; exit 0 ;;
    *) die "Unknown option: $a" ;;
  esac
done

# ---- 1. Database ---------------------------------------------------------------
if [ "$LOCAL_ONLY" -eq 0 ]; then
  [ -f .env ] || die ".env not found — nothing to connect to."
  command -v uv >/dev/null || die "uv is required (https://docs.astral.sh/uv/)."
  set -a; . ./.env; set +a
  [ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL is empty in .env."
  [ "${APP_ENV:-local}" != "production" ] || die "APP_ENV=production — refusing to wipe a production database."

  TARGET=$(python3 - <<'PY'
import os
from urllib.parse import urlsplit
u = urlsplit(os.environ["DATABASE_URL"].replace("+asyncpg", ""))
print(f"{u.hostname}:{u.port or 5432}{u.path}")
PY
)
  echo
  echo -e "${RED}THIS WILL PERMANENTLY DELETE EVERYTHING in the database:${NC} ${TARGET}"
  echo "  • all organisations, workspaces, projects, tasks, notes, invoices, money, files records…"
  echo "  • ALL user accounts (you will have to sign up again)"
  echo "  The tables themselves are kept. Uploaded files in Supabase Storage are NOT deleted."
  echo
  read -r -p "Type DELETE ALL DATA to continue: " answer
  [ "$answer" = "DELETE ALL DATA" ] || die "Cancelled. Nothing was changed."

  info "Wiping the database…"
  (cd apps/api && uv sync --quiet && uv run python ../../scripts/clear-db.py)
else
  warn "--local: skipping the database."
fi

# ---- 2. Local leftovers ---------------------------------------------------------
info "Removing local build, cache and log files…"
rm -rf apps/web/.next apps/web/out apps/web/.turbo .turbo apps/node_modules apps/web/playwright-report apps/web/test-results
rm -rf apps/web/coverage apps/api/coverage apps/api/.coverage apps/api/.pytest_cache apps/api/.mypy_cache apps/api/.ruff_cache
find . -path ./node_modules -prune -o -path ./apps/web/node_modules -prune -o -path ./apps/api/.venv -prune -o \
     -type d -name __pycache__ -print0 | xargs -0 -r rm -rf
find . -path ./node_modules -prune -o -path ./apps/web/node_modules -prune -o -path ./apps/api/.venv -prune -o \
     \( -name '*.tsbuildinfo' -o -name '*.log' -o -name '.coverage' \) -type f -print0 | xargs -0 -r rm -f
rm -rf .pgdata

if [ "$DEPS" -eq 1 ]; then
  info "Removing installed dependencies (node_modules, .venv)…"
  rm -rf node_modules apps/web/node_modules packages/*/node_modules apps/api/.venv
  warn "Run ./start.sh to reinstall them."
fi

# ---- 3. Browser ------------------------------------------------------------------
echo
info "Done. The application is fresh."
echo "Last step — clear THIS BROWSER's login cookies (a script can't reach your browser):"
echo "   1. start the app:  ./start.sh"
echo "   2. open:           http://localhost:3000/clear"
echo "   That signs out, removes cookies/storage and sends you to a clean sign-up page."
