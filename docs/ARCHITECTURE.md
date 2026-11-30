# Architecture

Aayama is a **modular monolith**: one FastAPI process (`apps/api`) and one Next.js app (`apps/web`) host
the shared kernel plus every feature module found under `modules/<key>/`. Supabase supplies Postgres,
Auth and Storage. This document describes what is on `main` today; anything marked _planned_ is in the
build prompt but not implemented yet.

Related: [DATA_MODEL](DATA_MODEL.md) · [API](API.md) · [MODULE_GUIDE](MODULE_GUIDE.md) ·
[ADRs](adr/) · [DECISIONS](DECISIONS.md) · [RUNBOOK](RUNBOOK.md)

## 1. C4 — system context

```mermaid
C4Context
  title Aayama — system context
  Person(user, "Account holder", "Personal user, organisation owner/admin/member/guest")
  System(aayama, "Aayama", "Workspaces, modules, projects, dashboards")
  System_Ext(supa_auth, "Supabase Auth", "Magic link + Google OAuth, issues JWTs")
  System_Ext(google, "Google", "OAuth identity provider")
  System_Ext(email, "Email delivery", "Supabase Auth mailer (confirmation and password-reset emails)")
  System_Ext(sentry, "Sentry", "Error reporting (API only today)")

  Rel(user, aayama, "Uses", "HTTPS")
  Rel(user, supa_auth, "Signs in", "HTTPS")
  Rel(supa_auth, google, "Delegates sign-in", "OAuth 2")
  Rel(supa_auth, email, "Sends confirmation and password-reset emails")
  Rel(aayama, supa_auth, "Verifies JWTs (HS256 secret or JWKS)")
  Rel(aayama, sentry, "Reports errors", "if SENTRY_DSN set")
```

## 2. C4 — containers

```mermaid
C4Container
  title Aayama — containers
  Person(user, "User")
  Container_Boundary(app, "Aayama") {
    Container(web, "Web app", "Next.js 15 App Router, React 19", "Shell, dashboard, module UIs (client components)")
    Container(api, "API", "Python 3.12, FastAPI, SQLAlchemy Core async", "Kernel + module routers, Authorizer, outbox dispatcher, job runner")
  }
  Container_Boundary(supa, "Supabase project") {
    ContainerDb(pg, "Postgres", "Supabase Postgres", "Schemas: core, timeline, one per module; RLS on every table")
    Container(auth, "Auth (GoTrue)", "Supabase", "Sessions, refresh-token rotation")
    Container(storage, "Storage", "Supabase", "Private buckets, signed URLs")
  }
  Container(redis, "Redis", "Redis 7", "Provisioned in docker-compose; unused until phase 6")

  Rel(user, web, "HTTPS")
  Rel(web, auth, "supabase-js: sign in, refresh, get access token")
  Rel(web, api, "REST /api/v1, Bearer JWT")
  Rel(api, pg, "asyncpg, privileged role, one transaction per request")
  Rel(api, storage, "Signed upload/download URLs", "service role key")
  Rel(auth, pg, "auth.users → trigger creates core.users row")
```

Key points:

- The browser **never writes to Postgres directly**. It uses Supabase only for authentication; all data
  goes through the API. RLS policies exist for the `authenticated` role, but they are read-only and act
  as a second line of defence (ADR-0004).
- The outbox dispatcher and the job runner run **inside every API process** (asyncio tasks started in
  the FastAPI lifespan; disable with `RUN_OUTBOX_DISPATCHER=false`). `FOR UPDATE SKIP LOCKED` and
  advisory locks make several replicas safe.
- Redis is provisioned in `infra/docker-compose.yml` and `REDIS_URL` exists in settings, but nothing uses
  it yet; `/readyz` reports it as `not-checked (phase 6)`.

## 3. Repository layout

```
apps/api/src/aayama_api/   FastAPI app: main.py, settings.py, cli.py, core/ (kernel), sdk/ (module surface)
apps/web/src/              Next.js app: app/ routes, components/shell, components/dashboard, sdk/, lib/
modules/<key>/             module.yaml + backend/ (Python pkg) + frontend/ (TSX) + tests/
packages/ui/               @aayama/ui design-system primitives
packages/contracts/        OpenAPI-generated TS types (generated file not committed yet — see DECISIONS)
supabase/                  migrations/, seed.sql, tests/bootstrap.sql, config.toml
infra/                     api.Dockerfile, web.Dockerfile, docker-compose.yml
scripts/                   gen-modules.mjs, gen-importlinter.py, check-migrations.mjs, bundle-sql.mjs
```

Modules on `main`: `projects` (manifest + frontend; data lives in `core`) and `timeline` (full backend,
own schema). Other catalogue modules (§19) are being built on parallel branches.

## 4. The module system

```mermaid
flowchart LR
  Y[modules/*/module.yaml] -->|load_manifest + pydantic validation| R[ModuleRegistry.discover]
  R -->|topological sort, cycle/nav/widget checks| O[load order]
  O -->|import modules.key.backend| B[BackendModule]
  B --> RT[router → mounted at /api/v1/workspaces/&#123;workspace_id&#125; + module_guard]
  B --> P[port → registry.get_port / ctx.port]
  B --> EH[event_handlers → EventBus.subscribe]
  B --> L[linkables → core links + pickers]
  B --> S[search → /api/v1/search]
  B --> J[jobs → JobRunner]
  B --> A[actions → registered_actions for Automations]
  B --> PS[project_stats → project progress]
  B --> H[on_install / on_purge hooks]
  Y -->|permissions| POL[PolicyTable.register module_capability]
  Y -->|scripts/gen-modules.mjs| G[apps/web/src/generated/modules.ts]
  G --> M[MODULE_MANIFESTS: picker, nav, widget catalogue]
  G --> LD[MODULE_LOADERS: dynamic import of @modules/key/frontend]
```

### 4.1 Manifest → registry (backend)

`core/manifest.py` defines the `module.yaml` schema (`ModuleManifest`). `ModuleRegistry.discover()`
(`core/registry.py`):

1. Loads every `modules/*/module.yaml`; the `key` must equal the folder name.
2. Validates the set: unknown `requires` rejected, dependency cycles rejected, nav first segments unique
   platform-wide, widget ids prefixed with `<key>.` and unique.
3. Imports `modules.<key>.backend` in dependency order and reads its exported `module = BackendModule(...)`.
4. Registers each manifest permission as a capability (`module_capability`, default role mapping), each
   event handler (must be declared in `events_consumed`), each automation action (must be declared in
   `actions_provided`), and each linkable resolver (must be declared as `linkable:<type>`).
5. `mount()` includes each module router under `/api/v1/workspaces/{workspace_id}` with the
   `module_guard` dependency.

`BackendModule` fields (`core/module_api.py`): `router`, `port`, `event_handlers`, `linkables`, `search`,
`actions`, `on_install`, `on_purge`, `project_stats`, `jobs`. Modules import the kernel **only** through
`aayama_api.sdk` (enforced by import-linter, ADR-0002).

Module lifecycle per workspace (`core/services/workspaces.py`): **install** (first enable inserts
`core.workspace_modules` and runs `on_install`) → **enable / disable** (soft; data kept; disabling
cascades to dependents; enabling auto-enables requirements) → **purge** (requires the module disabled,
dependents purged first, typed confirmation, runs `on_purge`). Every step writes `core.audit_log`.
System modules (`system: true`, e.g. timeline) are enabled on every new workspace and cannot be disabled.
Module migrations are **not** run per workspace: all schemas are created up front by the SQL migrations.

### 4.2 Frontend codegen, lazy loading, catch-all route

- `scripts/gen-modules.mjs` (runs before `dev`, `build`, `lint`, `typecheck`) writes
  `apps/web/src/generated/modules.ts` with `MODULE_MANIFESTS` and `MODULE_LOADERS`
  (`() => import("@modules/<key>/frontend")`).
- `@modules/*` is a tsconfig path to `../../modules/*`; `next.config.ts` sets `experimental.externalDir`
  so module code outside `apps/web` is compiled as app code.
- `app/(app)/w/[wsSlug]/[...path]/page.tsx` resolves the first URL segment to the module whose `nav[].path`
  declares it (`manifestByNavSegment`), checks the module is enabled in the workspace, lazy-loads the module
  bundle and renders `pages[segment]`. Dashboard widgets, project tabs, `/today` sections and quick-capture
  providers come from the same lazily loaded `FrontendModule` objects (`useEnabledFrontendModules`).
- Module frontends import only `@aayama/sdk` (`apps/web/src/sdk`), `@aayama/ui` and third-party packages
  (eslint-plugin-boundaries, ADR-0006).

## 5. Request lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant MW as Middleware (observability)
  participant D as FastAPI deps
  participant S as Service
  participant PG as Postgres
  participant DP as Dispatcher
  participant C as Consumer (e.g. timeline)
  B->>MW: PATCH /api/v1/workspaces/{ws}/projects/{p} (Bearer JWT, If-Match)
  MW->>MW: request_id (X-Request-ID or new), security headers, JSON access log
  MW->>D: get_conn → engine.begin() (ONE transaction = unit of work)
  D->>D: current_actor: verify JWT (HS256 or JWKS), upsert core.users safety net
  D->>D: [module routes] module_guard: workspace access + module enabled
  D->>D: require("project.update") → Authorizer.ensure (roles via SQL helpers → decide())
  D->>S: route handler → service
  S->>PG: business rows (text() SQL)
  S->>PG: insert core.outbox (publish) + core.audit_log
  D->>PG: COMMIT (all or nothing)
  PG-->>DP: pg_notify('aayama_outbox') (emitted; dispatcher currently polls)
  DP->>PG: select … from core.outbox for update skip locked
  DP->>C: own transaction per consumer; insert core.processed_events first
  C->>PG: projection rows (e.g. timeline.entries)
  DP->>PG: published_at = now()  /  attempts+1 → dead_lettered_at
```

1. **Auth** — `core/auth.py::current_actor` reads `Authorization: Bearer`, verifies with the HS256 secret
   or the JWKS key (audience `authenticated`, `exp` and `sub` required), and records the client IP
   (`X-Forwarded-For` first hop) for audit and rate limits.
2. **Guard** — module routes get `module_guard`: the workspace must exist, the caller must be a workspace
   member or hold a role on one of its projects (else 404), and the module must be enabled (else 404
   `module-disabled`). Core routers call `require(...)` directly.
3. **Capability check** — `require(capability)` builds a `Resource` from path params
   (`org_id`, `workspace_id`, `project_id`) and calls `Authorizer.ensure`. Module routes call
   `ctx.ensure(capability, project_id=…)`. Resources the caller cannot see at all return 404, not 403.
4. **Unit of work** — `get_conn` opens one connection and one transaction per request
   (`engine.begin()`); FastAPI caches the dependency so auth, authorizer, service, outbox and audit share it.
5. **Outbox** — `publish()` inserts into `core.outbox` in the same transaction; a rollback discards the event.
6. **Dispatcher** — `core/events.py::Dispatcher` polls every `OUTBOX_POLL_INTERVAL_SECONDS` (default 1 s),
   delivers to matching subscriptions (exact `type@version` or `*`), dedupes via `core.processed_events`,
   skips consumers whose module is disabled in that workspace, retries with exponential backoff and
   dead-letters after `OUTBOX_MAX_ATTEMPTS` (default 8). See ADR-0003.

Errors at any step become RFC 7807 `application/problem+json` (`core/errors.py`).

## 6. Permissions

Three scopes, evaluated in order (§6): **organisation role** (owner, admin, member, guest) →
**workspace role** (manager, editor, viewer) → **project role** (owner, lead, contributor, viewer).

| Piece | Where | What it does |
|---|---|---|
| Policy table | `core/permissions/policies.py` | `CORE_CAPABILITIES` + module capabilities registered at startup. `decide(cap, roles)` is a pure function. |
| Role resolution | SQL helpers in `20261130000100_core_rls.sql` | `core.org_role`, `core.workspace_role`, `core.project_role`, `core.can_read_entity`, … (`SECURITY DEFINER`) |
| Authorizer | `core/permissions/authorizer.py` | Loads a `RoleSet` once per (actor, resource) per request, applies `decide`, maps denials to 404/403. |
| Route dependency | `require("cap")` / `ctx.ensure("cap", project_id)` | Declares the capability on the route. |
| Frontend hint | `GET /workspaces/{id}/permissions` + `usePermission(cap, {projectId})` | Hides/disables UI; never trusted. |
| RLS | every table | Read-only `SELECT` policies for `authenticated`; second line of defence. |

Derivation rules (implemented in SQL): an explicit `workspace_members` row wins; otherwise organisation
owners/admins are implicit `manager` of every organisation workspace. Org members only see workspaces
they are added to. Guests never get workspace membership; they reach workspaces only through project
roles. Workspace managers act as `lead` on every project and, via `manager_override`, may exercise every
project/entity capability. Archived workspaces deny every mutating non-org capability. Personal
workspaces only ever have explicit members (they cannot be shared — `add_member` refuses). Full detail:
ADR-0004.

Tests: `tests/test_permission_matrix.py` enumerates every role combination × capability against an
independent oracle; `tests/test_rls.py` signs in as owner/member/guest/outsider with `role authenticated`
and asserts row visibility, and asserts every `core` table has RLS enabled.

## 7. Data ownership per schema

| Schema | Owner | Contents |
|---|---|---|
| `core` | kernel (`apps/api/src/aayama_api/core`) | identity profile, organisations, join codes, workspaces, workspace modules, projects (+ members), links, outbox, processed events, audit, slug redirects, layouts/presets/nav, onboarding, notifications, feature flags, idempotency keys, job runs |
| `timeline` | `modules/timeline` | `entries` (projection of every event) |
| `auth`, `storage` | Supabase | `auth.users` is referenced by `core.users.id`; a trigger on `auth.users` is the only object core creates there |
| other module schemas | each module | _planned_ — see [DATA_MODEL §4](DATA_MODEL.md#4-planned-module-schemas) |

Rules (§8.3): a module only writes its own schema; cross-schema foreign keys only to `core.workspaces`,
`core.users`, `core.projects`; everything else through ports or events. `scripts/check-migrations.mjs`
enforces that a migration named `<ts>_<module>_<desc>.sql` only creates/alters objects in that module's
schema. Projects lives in `core` because other modules need to FK to it (DECISIONS e).

## 8. Observability

| Signal | State on `main` |
|---|---|
| Logs | JSON to stdout (`core/observability.py`): `ts, level, logger, msg, request_id`, hashed `user` (sha256, 16 hex), plus `method, path, status, duration_ms` on access lines and `consumer, event` on dispatcher lines. `/healthz` and `/readyz` are not access-logged. |
| Request IDs | `X-Request-ID` honoured or generated, echoed in the response, stored as `trace_id` on outbox rows. |
| Errors | Sentry on the API when `SENTRY_DSN` is set (`traces_sample_rate=0.1`). Web Sentry: _planned_ (`NEXT_PUBLIC_SENTRY_DSN` is unused). |
| Health | `/healthz` (liveness, no DB) and `/readyz` (DB `select 1` + `outbox_lag_seconds`; 503 when DB fails). |
| Traces | _Planned_. `opentelemetry-*` are dependencies but no tracer/exporter is configured. |
| Metrics | _Planned_ (request rate/latency, outbox lag, job depth, join-code attempts). Outbox lag is available via `/readyz`; join-code attempts are in `core.join_code_attempts`. |
| Audit | `core.audit_log` for role changes, module lifecycle, join-code events, ownership transfers, deletions, link deletions. |

## 9. Security controls in code

- Security headers on every API response (HSTS, `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `CSP default-src 'none'; frame-ancestors 'none'`, `X-Frame-Options: DENY`); the web app sets a CSP,
  HSTS and `Permissions-Policy` in `next.config.ts`.
- Join codes: 8 random characters from an unambiguous alphabet, stored as HMAC-SHA256 with
  `JOIN_CODE_PEPPER`, shown once, expiry (default 30 days), `max_uses` with row lock, revoke/rotate,
  rate limits (5 failed per account, 30 failed per IP, per 10 minutes), audit on every redemption.
- Storage: private buckets, 5-minute signed URLs, MIME allow-list and 25 MB cap (`core/storage.py`).
- Idempotency keys on creates; ETag/If-Match on mutable resources (see [API](API.md)).

## 10. Scaling path (§17)

| Stage | Users | Shape | What in the code makes it possible |
|---|---|---|---|
| 1 (today) | Personal and small teams | One API container, one Supabase project, outbox polled in-process | Dispatcher + job runner in the API process |
| 2 | Hundreds of orgs | Multiple API replicas, Redis cache for dashboards, Redis Streams for events, read replica for reports | Dispatcher uses `FOR UPDATE SKIP LOCKED`; jobs use `pg_try_advisory_xact_lock` + `core.job_runs`; consumers are idempotent per `(consumer, event_id)`, so swapping the transport keeps semantics |
| 3 | Thousands of orgs | Extract heavy modules (mail sync, invoicing jobs) into services behind the same ports; partition events by workspace | Ports resolved through `registry.get_port`; events carry `workspace_id`; modules never share tables |
| 4 | Very large | Shard by organisation, dedicated search (Meilisearch/OpenSearch), CDN | Search is a per-module provider fan-out behind `/api/v1/search`; all ids are UUIDv7 |

Stage 2+ items are _planned_. With several replicas, correctness does not require any change. To reduce
load you may set `RUN_OUTBOX_DISPATCHER=false` on some replicas — note this flag stops **both** the
dispatcher and the job runner in that process, so keep it `true` on at least one.
