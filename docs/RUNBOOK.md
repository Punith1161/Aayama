# Runbook

Operating Aayama: local setup, first production setup on Supabase, deploys, migrations, secrets,
background work, health and logs. Restore: [runbook-restore.md](runbook-restore.md). Incidents:
[runbook-incident.md](runbook-incident.md).

## 1. Local setup

Prerequisites: Node 22 + pnpm 10 (corepack), Python 3.12 + uv, Supabase CLI (optional — tests do not need it).

```bash
cp .env.example .env                    # API settings (repo root)
cp .env.example apps/web/.env.local     # web reads only NEXT_PUBLIC_* from here
pnpm install
(cd apps/api && uv sync)
```

**Database options**

- With the Supabase CLI: `supabase start && supabase db reset` (applies all migrations + `seed.sql`;
  Postgres on 54322, API on 54321). Put the printed anon key in `NEXT_PUBLIC_SUPABASE_ANON_KEY` and the
  JWT secret in `SUPABASE_JWT_SECRET`.
- Without Docker: tests start an embedded Postgres (`pgserver`) automatically and apply
  `supabase/tests/bootstrap.sql` (stand-in `auth` schema and roles — **never** run it on Supabase) plus
  all migrations.

**Run**

```bash
(cd apps/api && uv run uvicorn --factory aayama_api.main:app_factory --reload)   # :8000
pnpm --filter @aayama/web dev                                                    # :3000 (runs codegen first)
```

Or `docker compose -f infra/docker-compose.yml up --build` (API + web + Redis; Postgres/Auth still from
`supabase start`).

**Checks** (same as CI): see README "Checks". `cd apps/api && uv run pytest` (68 tests on `main`).

## 2. Supabase setup for production (step by step)

1. **Create the project** in the Supabase dashboard. Pick the region closest to users (e.g. Mumbai for
   India). Save the database password in your password manager.
2. **Apply the schema** — either:
   - **SQL editor:** on your machine run `node scripts/bundle-sql.mjs`. It writes
     `supabase/aayama_all.sql` (all migrations in order + `seed.sql`, wrapped in one transaction). In the
     dashboard: SQL Editor → New query → paste the file → Run. Run it **once**, on an empty project.
     Do not paste `supabase/tests/bootstrap.sql`.
   - **CLI:** `supabase link --project-ref <ref>` then `supabase db push` (also what `deploy.yml` does with
     `SUPABASE_DB_URL`).
   Verify: Table editor shows schemas `core` and `timeline`; `select core.uuid_v7();` returns a UUID.
3. **Exposed schemas (Data API).** The web app talks to the **API**, not to PostgREST, so you do **not**
   need to add `core` to Settings → API → Exposed schemas. Leave it out unless you deliberately want
   read-only Supabase-client access (RLS would still restrict it to rows the user can see; there are no
   write policies). (Local `config.toml` exposes `core`; production does not need to.)
4. **Storage buckets.** Storage → New bucket → `documents` (Private) and `receipts` (Private). Do not make
   them public. The API signs 5-minute URLs with the service role key; the 25 MB cap and MIME allow-list
   are enforced by the API (`core/storage.py`). No module on `main` uses them yet; they are for the
   upcoming document and money/reimbursement modules.
5. **Auth settings** (Authentication → URL configuration / Providers / Sessions):
   - Site URL: `https://<web-domain>`
   - Redirect URLs: `https://<web-domain>/auth/callback` (add preview/staging domains too)
   - Email provider on, with **Confirm email turned OFF** for instant sign-up (Authentication → Providers → Email). If you turn it on, new users must click one confirmation email before signing in. Configure custom SMTP before launch; the built-in mailer is rate-limited.
   - Google provider: enable, paste the Google OAuth client id/secret; in Google Cloud add
     `https://<project-ref>.supabase.co/auth/v1/callback` as an authorised redirect URI.
   - JWT expiry: **3600** seconds. Refresh token rotation: **on** (reuse interval 10 s, matching
     `supabase/config.toml`).
6. **Keys** (Settings → API / JWT Keys): note the project URL, anon (publishable) key, service role
   (secret) key, and either the legacy JWT secret or the JWKS URL.
7. **Point-in-time recovery**: enable PITR on the production project (paid add-on) — see
   runbook-restore.md.

### Which env vars go where

| Variable | API | Web | Notes |
|---|---|---|---|
| `APP_ENV` | ✓ | | `production` |
| `DATABASE_URL` | ✓ | | `postgresql+asyncpg://postgres.<ref>:<password>@<host>:5432/postgres`. Use the **direct connection or the session pooler (port 5432)**. The transaction pooler (6543) breaks asyncpg prepared statements; the code does not disable the statement cache. The API needs a privileged role (it bypasses RLS by design and reads `auth.users`). |
| `SUPABASE_URL` | ✓ | | Storage signing |
| `SUPABASE_JWT_SECRET` | ✓ | | Only for HS256 (legacy secret) projects |
| `SUPABASE_JWKS_URL` | ✓ | | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` for asymmetric signing keys |
| `SUPABASE_JWT_AUDIENCE` | ✓ | | `authenticated` |
| `SUPABASE_SERVICE_ROLE_KEY` | ✓ only | **never** | Without it the API uses an in-memory storage double |
| `JOIN_CODE_PEPPER` | ✓ | | ≥ 32 random bytes; see rotation |
| `CORS_ORIGINS` | ✓ | | `https://<web-domain>` (comma-separated) |
| `SENTRY_DSN`, `LOG_LEVEL` | ✓ | | optional |
| `OUTBOX_POLL_INTERVAL_SECONDS`, `OUTBOX_MAX_ATTEMPTS`, `RUN_OUTBOX_DISPATCHER`, `JOBS_INTERVAL_SECONDS` | ✓ | | defaults 1.0, 8, true, 60 |
| `JOIN_CODE_RATE_LIMIT`, `JOIN_CODE_IP_RATE_LIMIT`, `JOIN_CODE_RATE_WINDOW_SECONDS` | ✓ | | defaults 5, 30, 600 |
| `REDIS_URL` | (✓) | | unused until phase 6 |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | | ✓ | baked in at **build time** |
| `NEXT_PUBLIC_API_URL` | | ✓ | API origin; also added to the web CSP `connect-src` at build time |
| `NEXT_PUBLIC_SITE_URL` | | ✓ | `metadataBase` |
| `NEXT_PUBLIC_SENTRY_DSN` | | (✓) | declared but not wired yet |

### JWKS vs HS256

`core/auth.py` picks the key by the token's `alg` header: HS256 → `SUPABASE_JWT_SECRET`; anything else →
`SUPABASE_JWKS_URL`. New Supabase projects sign with asymmetric keys → set `SUPABASE_JWKS_URL`. Legacy
projects → set the secret. When migrating a project to signing keys, set **both** until old access
tokens (≤ 1 h) have expired, then remove the secret.

## 3. Deploy

CI (`.github/workflows/ci.yml`) builds and pushes `ghcr.io/<repo>/api:<sha>` and `…/web:<sha>` on pushes
to `main`, with SBOM/provenance and a Trivy scan. `deploy.yml` runs after CI on `main` (environment
`staging`) and on `v*.*.*` tags (environment `production`, add required reviewers in GitHub):
`supabase db push --db-url $SUPABASE_DB_URL` first, then the rollout step — **currently a placeholder
`echo`**; wire your hosting platform's CLI there — then `curl $API_URL/readyz` if `vars.API_URL` is set.

- **API container** (`infra/api.Dockerfile`): non-root, port 8000, `uvicorn --factory
  aayama_api.main:app_factory --proxy-headers --forwarded-allow-ips "*"`, healthcheck on `/healthz`.
  Configure the platform's readiness probe on `/readyz`. Must sit behind a proxy that sets
  `X-Forwarded-For` (rate limits and audit IPs use its first hop). Modules are copied into the image
  (`MODULES_PATH=/app/modules`).
- **Web**: `infra/web.Dockerfile` (Next standalone, port 3000) with `NEXT_PUBLIC_*` passed as build args,
  or Vercel with the same env vars. The build runs `pnpm gen`, which reads `modules/` at the repo root,
  so set Vercel's root directory to the repo root and the build command to
  `pnpm --filter @aayama/web build` (untested on `main`).
- Production promotes the image digest built by CI for the tagged commit; do not rebuild.

## 4. Migrations policy

- File name `<yyyymmddhhmmss>_<module>_<desc>.sql`, timestamp inside the module's range (ROADMAP),
  DDL only in the module's schema — `node scripts/check-migrations.mjs` enforces it in CI.
- **Expand → migrate → contract.** Release N adds (nullable columns, new tables, dual writes); a later
  release backfills; only release N+1 or later drops what N stopped using. Never drop a column in the
  release that stops using it.
- **Migrations run before rollout** (deploy.yml step order). Every migration must be compatible with the
  currently running API version.
- Never edit a migration that has been applied anywhere; add a new one.
- New tables: enable RLS, grant select to `authenticated` only with a read policy, `grant all` to
  `service_role` (template in MODULE_GUIDE).
- For the SQL-editor path, paste only the new migration files, in order — not `aayama_all.sql` again.

## 5. Secrets rotation

| Secret | How | Impact |
|---|---|---|
| Service role key | Supabase → Settings → API (JWT keys / API keys): roll the secret key → update `SUPABASE_SERVICE_ROLE_KEY` on the API → redeploy | Storage signing fails between roll and redeploy; schedule a short window |
| JWT secret (legacy HS256) | Rolling it in Supabase invalidates **all** sessions and the anon/service keys derived from it; update `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (requires a **web rebuild**), redeploy | Every user signs in again. Prefer migrating to asymmetric signing keys (rotate by adding a new key; JWKS picks it up) |
| Asymmetric signing key | Supabase JWT Keys: create standby key → rotate → revoke old after 1 h | No API change; `PyJWKClient` fetches new keys |
| `JOIN_CODE_PEPPER` | Generate a new random value, set it, redeploy | **All existing join codes stop working** (hashes no longer match). Admins must rotate/create codes and redistribute. Rotate only on suspected leak. |
| Database password | Supabase → Database → Reset password; update `DATABASE_URL`, `SUPABASE_DB_URL` (GitHub secret) | API reconnects after redeploy |
| Google OAuth secret | Google Cloud → new secret → Supabase provider settings | none |

## 6. Outbox lag and dead letters

- `GET /readyz` → `checks.outbox_lag_seconds`: age of the oldest undelivered, non-dead-lettered event.
  Normal < 5 s. Sustained growth = dispatcher not running (check `RUN_OUTBOX_DISPATCHER`) or a consumer
  slow/failing.
- Inspect (SQL editor):

  ```sql
  select type, version, attempts, last_error, occurred_at from core.outbox
  where published_at is null order by occurred_at limit 50;
  select count(*) from core.outbox where dead_lettered_at is not null;
  ```
- After fixing the consumer bug and deploying: `python -m aayama_api.cli replay-dead-letters` (in the API
  container; resets every dead-lettered row), optionally `python -m aayama_api.cli drain-outbox`.
  Replays are safe: consumers that already succeeded are skipped via `core.processed_events`.
- Retention (_planned_ job): periodically delete `core.outbox` rows published > 30 days ago and
  `core.processed_events` older than that; also `core.idempotency_keys` and `core.join_code_attempts`
  older than a few days.

## 7. Scheduled jobs

Jobs come from modules (`BackendModule.jobs`); none are registered on `main` yet. The job runner ticks
every `JOBS_INTERVAL_SECONDS` in each API process; each job runs at most once per its interval across
replicas (advisory lock + `core.job_runs`).

```bash
python -m aayama_api.cli list-jobs           # key, module, interval
python -m aayama_api.cli run-job <key>       # run now, ignoring the schedule; prints rows affected
```

Status: `select * from core.job_runs;` (`last_error` holds the failure).

## 8. Health endpoints

| Endpoint | Meaning | Use as |
|---|---|---|
| `/healthz` | process is up (no DB) | liveness |
| `/readyz` | `select 1` + outbox lag; 503 + `degraded` if DB fails; Redis `not-checked` | readiness, smoke test |
| `/api/v1/meta` | API version + loaded modules | post-deploy verification |

## 9. Logs

JSON lines on stdout. Fields: `ts, level, logger, msg, request_id, user` (sha256 prefix of the user id),
and per logger: `aayama.access` (`method, path, status, duration_ms`), `aayama.events`
(`consumer, event`, exception), `aayama.jobs`, `aayama.registry` (`modules`). Find a user report by the
`X-Request-ID` response header → `request_id`. Outbox rows store the same id in `trace_id`. Audit trail of
who did what is in `core.audit_log`, not in logs.

## 10. Feature flags

`core.feature_flags(key, enabled_default)` + `core.feature_flag_overrides(flag_key, workspace_id?, user_id?, enabled)`.
Resolution in `GET /api/v1/feature-flags?workspace_id=`: user override > workspace override > default.
There is no admin UI or API yet; manage with SQL:

```sql
insert into core.feature_flags (key, description) values ('new_thing', 'Phase 7 preview');
insert into core.feature_flag_overrides (flag_key, workspace_id, enabled) values ('new_thing', '<ws-uuid>', true);
```

Nothing in the web app or modules reads flags yet; module rollout is currently controlled by enabling the
module per workspace.

## 11. Common operations

| Task | How |
|---|---|
| Restore a deleted workspace (≤ 30 days) | owner/org admin: `POST /api/v1/workspaces/{id}/restore`. There is no hard-purge job yet: deleted workspaces stay in the DB. |
| Org owner left / unreachable | SQL: `update core.organisation_members set role='owner' …` + `core.organisations.owner_id`, mirroring `transfer_ownership`; write an `audit_log` row manually |
| User locked out by join-code limits | wait 10 min, or `delete from core.join_code_attempts where user_id = '<id>' and not success;` |
