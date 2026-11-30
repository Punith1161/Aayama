# Decisions log: spec gaps, contradictions, open questions

The §23.3 list. Each entry says what the build prompt (v2) says, what we did, and where it lives in the
code on `main` (2430f17). Significant patterns also have ADRs.

## A. Spec gaps and contradictions, and how we resolved them

| # | Spec says | Resolution | Verified in |
|---|---|---|---|
| a | §8.1 `scopes: [workspace, project]` means *where a module lives*; §19's "Scopes" column lists `org, personal, freelance, any` — workspace kinds. | Two manifest fields: `scopes` (`workspace` / `project`) and `workspace_types` (`personal` / `organisation`). "Freelance" is an onboarding **template** (`recommended_for: [personal, office, freelance, other]`), not a workspace type. | `core/manifest.py`, `ModuleManifest.allowed_in` |
| b | §11 puts clients, invoices, reimbursements, expenses in one `money` schema; §8.3 says each module owns its schema. | Each module owns its own schema. Invoices will store `client_id` with **no cross-schema FK** and validate it through `ClientsPort`. Same pattern already used for `core.projects.client_id`. | `core_init.sql` (`client_id uuid -- no cross-schema FK`); module branches |
| c | §11 names a `time` schema for worklogs. | Schema named `worklogs` (matches the module key; `time` is also a SQL type name). | ROADMAP, module branch |
| d | Catalogue categories are `work/general/freelance/personal/system`; onboarding groups modules as Work / Money / Life / Collaboration. | Manifest `category` ∈ `work, money, life, collaboration, system`. | `Category` literal in `core/manifest.py`; modules settings page labels |
| e | Projects is a catalogue module, but other modules FK to `core.projects` (§8.3 rule 3). | Tables stay in `core`; the `projects` manifest (`database_schema: core`) only toggles the feature, nav and widgets per workspace. Core routes check it is enabled for list/create. | `modules/projects/module.yaml`, `core/routers/projects.py` |
| f | §6 wants RLS "second line of defence" but doesn't say who writes. | RLS policies are **read-only** for `authenticated`; no write policies. The API uses a privileged connection and enforces capabilities. Rationale in ADR-0004. | `core_rls.sql` |
| g | §3 "for example 5 attempts per 10 minutes" per IP and per account. | **5 failed attempts per account + 30 failed per IP per 10 minutes**; offices share NAT IPs. Successful attempts don't count. 429 + `Retry-After`. | `settings.py`, `organisations._check_rate_limit` |
| h | §3: members see only projects they're added to; §4/§6: org admins manage workspaces. Guests: "specific projects only". | Members see only workspaces they're granted and only projects they're added to; workspace managers (incl. org owners/admins, implicit managers of every org workspace) see all projects. Guests are org members with role `guest`, never get workspace membership, only project access. Outside guests deferred (open question 1). | `core.workspace_role`, `core.project_role`, `add_org_member` |
| i | §4.3 "members can request changes"; assumption 5 "need admin approval". | Editors hold `workspace.modules.request`; their toggles create `core.module_change_requests` that managers approve/reject. Personal-workspace owners change modules freely. | `workspaces.request_module_change` / `decide_module_request` |
| j | §4.1 "name unique per owner or organisation for URL purposes" vs URL `/w/[slug]` with no owner segment. | Workspace (and org) **slugs are global**; **names** are unique per owner (personal) or per org, case-insensitive (service check). | `core/slugs.py`, `workspaces.create_workspace` |
| k | §7 "layouts versioned JSON with `schema_version`, migrated on read" but no schema given; breakpoints 12/8/1. | Layout **schema v2**: `{items (12-col), md (8-col or null = derived), sm_order, hidden}`; v1 `{widgets:[{id,x,y,w,h,visible}]}` is migrated on read; revision used as ETag. | `core/services/dashboard.py`, `tests/test_dashboard.py` |
| l | §13 says Next.js 15; Next.js 16 exists. | **Pinned Next.js 15.5.29** per spec (React 19.3). Upgrade is a separate decision. | `apps/web/package.json` |
| m | UUIDv7 required (§10.2); Postgres < 18 has no `uuidv7()`. | `core.uuid_v7()` in PL/pgSQL from `gen_random_uuid()` bytes; **pgcrypto not required** (built-in since PG13). | `core_init.sql` |
| n | §14 "Sessions listed in `/account` with revoke". | supabase-js cannot list a user's other sessions client-side. Plan: `/account` offers "sign out everywhere" (`signOut({scope:'global'})`). The `/account` route is **not built yet**; the top-bar Sign out already uses the default `global` scope. | ADR-0007 |
| o | §9.2 "LISTEN/NOTIFY in phase 1". | Outbox table + NOTIFY trigger exist, but the dispatcher **polls** (1 s); LISTEN is a future latency optimisation. | ADR-0003 |
| p | §12 "Alembic or Supabase SQL migrations, one tool". | Supabase SQL migrations only; repositories use SQLAlchemy Core `text()`. Kernel services still contain SQL directly (tech debt). | ADR-0001 |
| q | §3 "SHA-256 with a server-side pepper". | HMAC-SHA256 keyed with `JOIN_CODE_PEPPER` (stronger construction, same intent). Codes are normalised (case/dashes) before hashing. | `organisations.hash_code` |
| r | §10.1 slug changes "301-redirect". | Redirect history in `core.slug_redirects`; `by-slug` endpoints return `redirected: true` and the client calls `router.replace` — no HTTP 301 (pages are client-rendered). | ADR-0005 |
| s | Module schemas installed "per workspace" on enable (§8.2). | All module schemas are created by migrations at deploy time; "install" = first enable creates the `workspace_modules` row and runs `on_install` to seed defaults. | `enable_module` |
| t | Archive "hides and makes read-only" (§4.1). | Every mutating non-org capability is denied in archived workspaces; personal views (layout, nav) stay editable. Archived workspaces remain listed with an "archived" banner (not hidden). | `policies.decide`, `w/[wsSlug]/layout.tsx` |

## B. Discrepancies between spec, docs and code (look like bugs or gaps)

Found while writing these docs; none were fixed here (docs-only branch).

1. **Missing web routes.** `/onboarding`, `/join` (+ `/join/[code]`), `/account`, `/o/[orgSlug]…` are
   linked from the app (`(app)/layout.tsx` redirects users with `needs_onboarding` to `/onboarding`; the
   landing page links `/join`; the switcher links `/o/<slug>`) but no route exists → a brand-new user is
   sent to a 404. The API side (onboarding state, join preview/redeem, org pages' data) exists.
2. **Projects module "disabled" is only partly enforced.** Only list and create check that the Projects
   module is enabled; get/by-slug/patch/delete/members/owner work when it is off, and project linkables
   and search ignore it.
3. **Module change request notifications** go only to explicit `workspace_members` with role `manager`;
   org owners/admins who are implicit managers are not notified.
4. **`packages/contracts/src/openapi.ts` is not committed**, though `index.ts` re-exports it; CI does not
   regenerate or diff it (§15 says "committed, checked in CI").
5. **Observability gaps vs §16:** no OpenTelemetry tracing/exporter configured (deps installed), no
   metrics, web Sentry not wired (`NEXT_PUBLIC_SENTRY_DSN` unused).
6. **Outbox retries have no jitter** and back off from `occurred_at`; no retention for `core.outbox`,
   `core.processed_events`, `core.idempotency_keys`, `core.join_code_attempts`.
7. **No hard purge of deleted workspaces** after the 30-day recovery window (no job); deleted organisations
   have no restore endpoint.
8. **Feature flags** have a table and a read endpoint but nothing consumes them and there is no admin API.
9. **Deploy workflow rollout step is a placeholder** (`echo`); no preview environments, Playwright smoke
   tests, axe, k6, or `docs/module-graph.md` generation (§15, §21). Coverage gate is 60 % overall; §21's
   80 % for core is not enforced.
10. **Rate limiting** exists only for join codes; §12 also lists invites (and login, which Supabase handles).
11. **Minor 404/403 inconsistencies:** `GET /workspaces/{id}/permissions` answers outsiders with empty
    capabilities instead of 404; archive/unarchive return 403 (not 404) to outsiders;
    `GET /workspaces/{id}/projects` returns `[]` or `module-disabled` to outsiders instead of 404.
12. **Postgres version mismatch:** `supabase/config.toml` uses `major_version = 15`, CI tests on Postgres
    16.6; new hosted Supabase projects run 15 or 17 depending on creation date.
13. **Reserved slugs are defined twice** (`core.is_reserved_slug` and `core/slugs.py::RESERVED`) — keep in
    sync. An explicitly requested workspace slug is not checked against `slug_redirects`, so it could
    shadow another workspace's old URL.
14. **Workspace currency/timezone fallback** is the workspace *owner's* profile, not the viewer's
    (`load_workspace`). Probably intended; confirm.
15. **Project events carry no `path`**, so their timeline entries are not clickable.
16. **`DATABASE_URL` and Supabase pooler:** asyncpg + transaction pooler (6543) fails on prepared
    statements; the runbook prescribes the session pooler/direct connection.
17. **Per-route `metadata` and canonical URLs** (§10.1) are not implemented; titles are set via
    `document.title` in client components.

## C. Questions for you

1. **Outside guests (spec open question 1).** Should a workspace be shareable with someone outside any
   organisation (e.g. a freelance client as Guest)? Today guests must be org members; personal
   workspaces cannot be shared at all.
2. **Join-code approval default (spec open question 2).** Should `requires_approval` be on by default for
   organisations? Today it defaults to **off** (the code created with a new organisation joins
   immediately as `member`).
3. **Mascot (spec open question 3).** Mascot is Kiri, an original kingfisher (replaced the earlier rabbit, Pico). It is implemented and
   can be switched off per user.
4. **RPO 15 min / RTO 1 h** — confirm, and confirm buying Supabase PITR (runbook-restore.md).
5. **Storage buckets** — `documents` and `receipts` private buckets are assumed; Storage is not covered
   by DB PITR. Do you need file backups/versioning?
6. **Hosting** — which platform runs the API container (Fly.io, Render, Railway, Cloud Run…) and do you
   want the web on Vercel or as a container? Needed to finish `deploy.yml`.
7. **Next.js 16** — stay on 15 (as specified) for now, or plan an upgrade after phase 8?
8. **Org slug changes** — workspace slugs may change once; organisation slugs currently have no limit.
   Apply the same "once" rule?
9. **Archived workspaces** — keep them visible (read-only with a banner, current behaviour) or hide them
   from the switcher as §4.1 "hides" suggests?
10. **Default currency INR / timezone Asia/Kolkata** for new accounts (assumption 6) — confirm.
