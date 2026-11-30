# API

FastAPI app, base path `/api/v1`. The live schema is served at `/api/v1/openapi.json` and interactive docs
at `/api/v1/docs`. The table below was generated from `create_app(start_dispatcher=False).openapi()` on
`main` (2430f17): **80 operations** (78 core + timeline). Not in the schema: `/healthz`, `/readyz`,
`/api/v1/meta` (version + loaded modules).

## 1. Conventions

| Topic | Rule (as implemented) |
|---|---|
| Versioning | Path prefix `/api/v1`. Breaking changes → `/api/v2`; events and ports version separately (`type@N`). |
| Naming | Plural nouns, kebab-case (`join-codes`, `module-requests`, `linkable-types`, `feature-flags`). |
| Nesting | At most one level below a workspace or organisation: `/workspaces/{id}/projects/{pid}/members` is the deepest shape; module routes are `/workspaces/{id}/<resource>`; use `/tasks/{id}` rather than `/projects/{pid}/tasks/{id}`. |
| PATCH vs PUT | `PATCH` = partial update (only sent fields change; `exclude_unset`). `PUT` = replace or set a value (`/dashboard/layout`, `/nav`, `/modules/{key}` `{enabled}`, `/owner`). Bodies reject unknown fields (`extra="forbid"`). |
| Ids | UUIDv7 in paths and bodies; never sequential integers. Human slugs only via `by-slug` lookups. |
| Auth | `Authorization: Bearer <Supabase access token>` on everything except health. Missing/invalid → 401. |
| Errors | RFC 7807 `application/problem+json` (below). |
| Rate limits | Join-code preview/redeem: 429 after **5 failed attempts per account** or **30 failed attempts per IP** within **10 minutes** (`JOIN_CODE_RATE_LIMIT`, `JOIN_CODE_IP_RATE_LIMIT`, `JOIN_CODE_RATE_WINDOW_SECONDS`), with `Retry-After: 600`. Offices share NAT IPs, hence the higher IP limit. No other route is rate-limited yet. |

### Cursor pagination

`?cursor=&limit=`. Response `{ "items": [...], "next_cursor": "…" | null }` (`Page` in the SDK). The cursor
is opaque base64url JSON of the sort key (timeline: `[occurred_at, id]`). `clamp_limit` bounds limits
(timeline default 30, max 100). Fetch `limit + 1` rows to know whether a next page exists. Core list
endpoints that return bounded sets (members, projects, modules) return plain arrays; audit and
notifications use `limit` only.

### Idempotency-Key

Creates that support it (`POST /workspaces/{id}/projects` in core; modules via `idempotent(...)`):
send `Idempotency-Key: <uuid>`. First call stores `(user_id, key) → request hash + response` in
`core.idempotency_keys` within the same transaction. A repeat with the same key and same body returns the
stored body; the same key with a different body → **409** `conflict`. Keys are per user; there is no
expiry job yet. The web SDK: `api.post(path, body, { idempotencyKey: newIdempotencyKey() })`.

### ETag / If-Match

| Resource | ETag | If-Match |
|---|---|---|
| Project (`GET`, `GET by-slug`, `PATCH`) | weak, `W/"<sha256(id|updated_at)[:20]>"` | optional on `PATCH`; mismatch → **412** |
| Dashboard layout (`GET`, `PUT`) | `"layout-<revision>"` | optional on `PUT`; stale revision → **412** with "changed in another tab" |

`*` matches anything. `check_if_match(..., required=True)` returns **428** `precondition-required` when the
header is missing; no core route requires it today, modules may. The SDK sends `If-Match` when you pass
`etag`.

### RFC 7807 problems

```json
{
  "type": "https://aayama.app/problems/precondition-failed",
  "title": "The resource changed since you loaded it",
  "status": 412,
  "detail": "The resource changed since you loaded it",
  "instance": "/api/v1/workspaces/0193…/projects/0193…"
}
```

| status | `type` suffix | When |
|---|---|---|
| 401 | `unauthenticated` | no/invalid/expired token |
| 403 | `forbidden` | can see the resource but lacks the capability |
| 404 | `not-found` | missing, **or** the caller may not know it exists |
| 404 | `module-disabled` | module route in a workspace that has not enabled it |
| 409 | `conflict` | business conflict, idempotency-key reuse, DB integrity error |
| 412 | `precondition-failed` | `If-Match` stale |
| 428 | `precondition-required` | `If-Match` required but missing |
| 422 | `validation-failed` | body/params invalid; includes `errors: [{loc, msg, type}]` |
| 429 | `rate-limited` | join-code limits; `retry_after` field + `Retry-After` header |

Extra fields appear when useful, e.g. removing a member who owns projects:

```json
{ "type": "https://aayama.app/problems/conflict", "title": "Conflict", "status": 409,
  "detail": "Transfer ownership of their projects first", "instance": "/api/v1/organisations/…/members/…",
  "projects": [{ "id": "…", "name": "Client Portal", "workspace_slug": "cfoverse-office", "slug": "client-portal" }] }
```

Other framework HTTP errors map to `type …/http-<status>`.

## 2. Endpoints

"Capability" is the `require(...)` dependency on the route, or the check made in the handler/service.
"auth" = any signed-in user; visibility is then filtered in SQL.

### Me, onboarding, notifications, catalogue

| Method | Path | Capability |
|---|---|---|
| GET | `/api/v1/me` | auth (user, orgs, workspaces with role + enabled modules, onboarding, invitations, `needs_onboarding`) |
| PATCH | `/api/v1/me` | auth (own profile) |
| GET | `/api/v1/me/invitations` | auth (invitations matching the token email) |
| POST | `/api/v1/me/invitations/{invitation_id}/accept` | auth + email match |
| GET | `/api/v1/onboarding` | auth |
| PUT | `/api/v1/onboarding` | auth (`{step 1..8, data}`) |
| POST | `/api/v1/onboarding/complete` | auth |
| GET | `/api/v1/notifications` | auth (own) |
| POST | `/api/v1/notifications/read` | auth (own; `ids` optional = all) |
| GET | `/api/v1/modules` | auth (module catalogue = manifests) |
| GET | `/api/v1/feature-flags` | auth (`?workspace_id`; user override > workspace override > default) |

### Organisations

| Method | Path | Capability |
|---|---|---|
| GET | `/api/v1/organisations` | auth (own memberships) |
| POST | `/api/v1/organisations` | auth (creator becomes owner; response includes a join code **once**) |
| POST | `/api/v1/organisations/join/preview` | auth + join-code rate limit |
| POST | `/api/v1/organisations/join` | auth + join-code rate limit (`{status: joined|pending}`) |
| GET | `/api/v1/organisations/by-slug/{slug}` | auth + membership (404 otherwise); `redirected` flag |
| GET | `/api/v1/organisations/{org_id}` | `org.read` |
| PATCH | `/api/v1/organisations/{org_id}` | `org.update` |
| DELETE | `/api/v1/organisations/{org_id}` | `org.delete` (soft delete org + its workspaces) |
| PUT | `/api/v1/organisations/{org_id}/owner` | `org.transfer` |
| GET | `/api/v1/organisations/{org_id}/members` | `org.members.read` |
| PATCH | `/api/v1/organisations/{org_id}/members/{user_id}` | `org.members.manage` (only owner may grant admin) |
| DELETE | `/api/v1/organisations/{org_id}/members/{user_id}` | `org.members.manage` |
| POST | `/api/v1/organisations/{org_id}/leave` | `org.read` |
| GET | `/api/v1/organisations/{org_id}/members/{user_id}/owned-projects` | `org.members.manage` |
| GET | `/api/v1/organisations/{org_id}/join-codes` | `org.codes.manage` (hints only) |
| POST | `/api/v1/organisations/{org_id}/join-codes` | `org.codes.manage` (plain code returned once) |
| POST | `/api/v1/organisations/{org_id}/join-codes/{code_id}/rotate` | `org.codes.manage` |
| DELETE | `/api/v1/organisations/{org_id}/join-codes/{code_id}` | `org.codes.manage` (revoke) |
| GET | `/api/v1/organisations/{org_id}/join-requests` | `org.members.manage` |
| POST | `/api/v1/organisations/{org_id}/join-requests/{request_id}` | `org.members.manage` (`{approve}`) |
| POST | `/api/v1/organisations/{org_id}/invitations` | `org.members.manage` |
| GET | `/api/v1/organisations/{org_id}/invitations` | `org.members.manage` |
| GET | `/api/v1/organisations/{org_id}/audit` | `org.audit.read` |

### Workspaces and modules

| Method | Path | Capability |
|---|---|---|
| GET | `/api/v1/workspaces` | auth (member, implicit manager, or project guest) |
| POST | `/api/v1/workspaces` | auth; `org.workspaces.create` when `org_id` is set |
| GET | `/api/v1/workspaces/deleted` | auth (owner or org owner/admin; within 30 days) |
| GET | `/api/v1/workspaces/by-slug/{slug}` | auth + access (404 otherwise); `redirected` flag |
| GET | `/api/v1/workspaces/{workspace_id}` | auth + access (404 otherwise) |
| PATCH | `/api/v1/workspaces/{workspace_id}` | `workspace.update` (slug changeable once) |
| DELETE | `/api/v1/workspaces/{workspace_id}` | `workspace.delete` (`{confirm_name}`; soft delete) |
| POST | `/api/v1/workspaces/{workspace_id}/archive` | workspace role `manager` (checked in handler) |
| POST | `/api/v1/workspaces/{workspace_id}/unarchive` | workspace role `manager` (checked in handler) |
| POST | `/api/v1/workspaces/{workspace_id}/restore` | owner or org owner/admin (service) |
| GET | `/api/v1/workspaces/{workspace_id}/members` | `workspace.members.read` |
| POST | `/api/v1/workspaces/{workspace_id}/members` | `workspace.members.manage` (org members only; not guests; not personal) |
| DELETE | `/api/v1/workspaces/{workspace_id}/members/{user_id}` | `workspace.members.manage` |
| GET | `/api/v1/workspaces/{workspace_id}/modules` | `workspace.read` |
| PUT | `/api/v1/workspaces/{workspace_id}/modules/{module_key}` | `workspace.modules.manage` (`{enabled}`) |
| PUT | `/api/v1/workspaces/{workspace_id}/modules/{module_key}/settings` | `workspace.modules.manage` |
| POST | `/api/v1/workspaces/{workspace_id}/modules/{module_key}/purge` | `workspace.modules.manage` (`{confirm: "<key>"}`) |
| GET | `/api/v1/workspaces/{workspace_id}/module-requests` | `workspace.modules.manage` |
| POST | `/api/v1/workspaces/{workspace_id}/module-requests` | `workspace.modules.request` |
| POST | `/api/v1/workspaces/{workspace_id}/module-requests/{request_id}` | `workspace.modules.manage` (`{approve}`) |
| GET | `/api/v1/workspaces/{workspace_id}/permissions` | auth (returns caller's roles + capabilities; `?project_id`) |
| GET | `/api/v1/workspaces/{workspace_id}/audit` | `workspace.audit.read` |

### Projects (core routes; Projects module must be enabled for list/create)

| Method | Path | Capability |
|---|---|---|
| GET | `/api/v1/workspaces/{workspace_id}/projects` | auth; rows filtered by `has_project_role(viewer)`; `?status` |
| POST | `/api/v1/workspaces/{workspace_id}/projects` | `project.create`; `Idempotency-Key` |
| GET | `/api/v1/workspaces/{workspace_id}/projects/by-slug/{slug}` | `project.read` (checked in handler); ETag |
| GET | `/api/v1/workspaces/{workspace_id}/projects/{project_id}` | `project.read`; ETag |
| PATCH | `/api/v1/workspaces/{workspace_id}/projects/{project_id}` | `project.update`; If-Match |
| DELETE | `/api/v1/workspaces/{workspace_id}/projects/{project_id}` | `project.delete` |
| PUT | `/api/v1/workspaces/{workspace_id}/projects/{project_id}/owner` | `project.transfer` |
| GET | `/api/v1/workspaces/{workspace_id}/projects/{project_id}/members` | `project.read` |
| POST | `/api/v1/workspaces/{workspace_id}/projects/{project_id}/members` | `project.members.manage` (add or change role) |
| DELETE | `/api/v1/workspaces/{workspace_id}/projects/{project_id}/members/{user_id}` | `project.members.manage` |

### Dashboard and navigation (personal views)

| Method | Path | Capability |
|---|---|---|
| GET | `/api/v1/workspaces/{workspace_id}/dashboard/layout` | `workspace.read`; ETag |
| PUT | `/api/v1/workspaces/{workspace_id}/dashboard/layout` | `workspace.read`; If-Match (allowed in archived workspaces) |
| DELETE | `/api/v1/workspaces/{workspace_id}/dashboard/layout` | `workspace.read` (reset to default) |
| GET | `/api/v1/workspaces/{workspace_id}/dashboard/presets` | `workspace.read` (built-ins: overview, focus, money-heavy, blank + own) |
| POST | `/api/v1/workspaces/{workspace_id}/dashboard/presets` | `workspace.read` |
| DELETE | `/api/v1/workspaces/{workspace_id}/dashboard/presets/{preset_id}` | `workspace.read` (own only) |
| GET | `/api/v1/workspaces/{workspace_id}/nav` | `workspace.read` |
| PUT | `/api/v1/workspaces/{workspace_id}/nav` | `workspace.read` |

Note: `workspace.read` needs a workspace role, so project-only guests cannot store layouts or nav.

### Links and search

| Method | Path | Capability |
|---|---|---|
| GET | `/api/v1/workspaces/{workspace_id}/links` | workspace access or project guest; `?entity_type&entity_id`; items filtered by each module's resolver |
| POST | `/api/v1/workspaces/{workspace_id}/links` | `link.create` for members; guests: access check only (both ends must be visible to the caller) |
| DELETE | `/api/v1/workspaces/{workspace_id}/links/{link_id}` | `link.delete` |
| GET | `/api/v1/workspaces/{workspace_id}/linkable-types` | workspace access or project guest |
| GET | `/api/v1/search` | auth; `?q` (1..200), `workspace_id`, `types[]`, `limit ≤ 50`; across visible workspaces |

### Modules

| Method | Path | Capability |
|---|---|---|
| GET | `/api/v1/workspaces/{workspace_id}/timeline` | `module_guard` + `timeline.read` (project-aware); `?limit&cursor&entity_type&entity_id&project_id` |

Spec §10.2 routes not on `main` yet: `POST /workspaces/{wsId}/tasks`, `GET …/projects/{projectId}/tasks`
(tasks module, planned).

## 3. Clients

- Web: `@aayama/sdk` `api.get/post/put/patch/del/raw` (adds Bearer, If-Match, Idempotency-Key; throws
  `ApiError` with `.status`, `.problem`, `.code`).
- TypeScript types: `pnpm --filter @aayama/web gen:api` writes `packages/contracts/src/openapi.ts` from a
  running API. The file is not committed yet and CI does not check drift (DECISIONS).
