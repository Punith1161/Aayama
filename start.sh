#!/usr/bin/env bash
# Starts Aayama locally: API (FastAPI, port 8000) and web (Next.js, port 3000).
# Usage: ./start.sh            -> install deps if needed, start both
#        ./start.sh --check    -> only verify tools and config, do not start
set -euo pipefail
cd "$(dirname "$0")"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
info() { echo -e "${GREEN}==>${NC} $*"; }
warn() { echo -e "${YELLOW}!!${NC} $*"; }
die()  { echo -e "${RED}xx${NC} $*" >&2; exit 1; }

# 1. Tools ------------------------------------------------------------------
command -v node >/dev/null || die "Node.js 22+ is required (https://nodejs.org)"
command -v pnpm >/dev/null || die "pnpm is required: npm i -g pnpm@10"
command -v uv   >/dev/null || die "uv is required: https://docs.astral.sh/uv/getting-started/installation/"
info "node $(node -v), pnpm $(pnpm -v), uv $(uv --version | awk '{print $2}')"

# 2. Config (.env files are git-ignored; created from the committed examples) --
if [ ! -f .env ]; then
  cp .env.example .env
  warn "Created .env from .env.example — fill in SUPABASE_JWT_SECRET etc. when you have a Supabase project."
fi
if [ ! -f apps/web/.env.local ]; then
  cp .env.example apps/web/.env.local
  warn "Created apps/web/.env.local — set NEXT_PUBLIC_SUPABASE_ANON_KEY from your Supabase project to enable sign-in."
fi

if [ "${1:-}" = "--check" ]; then
  info "Checks passed. Run ./start.sh to launch."
  exit 0
fi

# 3. Dependencies -------------------------------------------------------------
info "Installing web dependencies (pnpm)…"
pnpm install --frozen-lockfile >/dev/null 2>&1 || pnpm install
info "Installing API dependencies (uv)…"
(cd apps/api && uv sync --quiet)

# 4. Start both servers; Ctrl+C stops both -------------------------------------
PIDS=()
cleanup() {
  info "Stopping servers…"
  for pid in "${PIDS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

info "Starting API on http://localhost:8000  (docs: http://localhost:8000/api/v1/docs)"
(cd apps/api && PYTHONPATH=../.. exec uv run uvicorn --factory aayama_api.main:app_factory \
    --host 127.0.0.1 --port 8000 --reload) &
PIDS+=($!)

info "Starting web on http://localhost:3000"
(cd apps/web && exec pnpm exec next dev -p 3000) &
PIDS+=($!)

info "Both running. Open http://localhost:3000  —  press Ctrl+C to stop."
wait
