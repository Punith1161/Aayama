# ADR-0005: URLs, slugs and identifiers

- **Status:** Accepted (implemented on `main`)
- **Date:** 2026-11-30
- Shaped by skill: engineering:system-design (API and URL design)

## Context

§10 asks for readable, stable, shareable URLs with no internal ids, nesting that mirrors ownership,
redirects after renames, reserved words blocked, and time-sortable UUIDv7 public ids in the API.

## Decision

### Human URLs use slugs

| Entity | Scope of uniqueness | Conflict strategy | Changeable | Code |
|---|---|---|---|---|
| Organisation | global (`core.organisations.slug unique`) | numeric suffix `-2`, `-3`… | via `PATCH /organisations/{id}` (no limit) | `unique_global_slug` |
| Workspace | global (`core.workspaces.slug unique`) — URL is `/w/[slug]` | numeric suffix | **once** (`slug_changed` flag) | `unique_global_slug`, `update_workspace` |
| Project | within its workspace (`unique (workspace_id, slug)`) | 4-char random suffix from `abcdefghjkmnpqrstuvwxyz23456789` (`auth-platform-revamp-3f9a`) | via `PATCH` | `unique_child_slug` |
| Note | within its workspace | same as project | — | _planned_ (notes module) |

- `slugify` (`core/slugs.py`): NFKD → ASCII, non-alphanumerics → `-`, lowercase, max 48 chars, empty →
  `untitled`. Valid slug: `^[a-z0-9]+(-[a-z0-9]+)*$`, ≤ 64 chars, not reserved (DB check constraint).
- Global slug allocation also skips slugs present in `core.slug_redirects`, so an old URL never starts
  pointing at a different entity.
- Workspace **names** are unique per owner (personal) or per organisation (case-insensitive), checked in
  the service; slugs are global because the URL has no owner segment.

### Reserved slugs

`api, login, logout, join, settings, admin, static, today, account, new, onboarding, o, w, auth, help, _next`
— defined twice, kept in sync by hand: `core.is_reserved_slug()` (DB check constraint on organisations and
workspaces) and `RESERVED` in `core/slugs.py`. Auto-generated reserved bases get `-space` appended
(`today` → `today-space`).

### Slug history

`core.slug_redirects(entity_type, parent_id, old_slug, entity_id)`, unique on
`(entity_type, coalesce(parent_id, zero-uuid), old_slug)`. Renames insert a row. The `by-slug` endpoints
(`/organisations/by-slug/{slug}`, `/workspaces/by-slug/{slug}`, `/workspaces/{id}/projects/by-slug/{slug}`)
return the entity plus `redirected: true` when resolved through history, and the web app then
`router.replace`s to the canonical URL. This is a client-side redirect, not an HTTP 301 (§10.1 asks for
301; see DECISIONS).

### Identifiers

All primary keys are UUIDv7 from `core.uuid_v7()`: 48-bit millisecond timestamp written over the bytes
of `gen_random_uuid()`, version and variant bits set. No extension (pgcrypto/pg_uuidv7) needed;
`gen_random_uuid()` is built into Postgres 13+. The only sequential id is the internal
`core.join_code_attempts.id` identity, never exposed.

### URL rules

Web routes on `main`: `/`, `/login`, `/auth/callback`, `/today`, `/w/[wsSlug]`, `/w/[wsSlug]/settings`,
`/settings/modules`, `/settings/members`, `/settings/layout`, and the module catch-all
`/w/[wsSlug]/[...path]` (ADR-0006). Lowercase, hyphenated; query strings for view state only
(`?task=<id>` style deep links are the convention in `EntitySummary.path`). `/onboarding`, `/join/[code]`,
`/account`, `/o/[orgSlug]…` are _planned_ (referenced by the app but not built yet).

API routes: `/api/v1`, plural kebab-case, ids not slugs (see [API.md](../API.md)).

## Consequences

- Renaming never breaks shared links (for slugs that changed through the API).
- Global workspace slugs leak nothing about the owner but mean popular names get suffixes.
- The workspace slug "edit once" rule prevents redirect chains; organisations have no such limit yet.
- Reserved words live in two places; changing one without the other produces confusing 409s.

## Alternatives considered

| Option | Why not |
|---|---|
| `/o/[org]/w/[ws]` nested URLs | Longer URLs; personal workspaces would need a fake parent; moving a workspace would change every URL. |
| Ids in URLs (`/w/0193…`) | Not readable or shareable (§10 principle). |
| UUIDv4 | Not time-sortable; worse index locality and no natural cursor order. |
| `pg_uuidv7` / pgcrypto extension | Extra extension to enable on Supabase; the PL/pgSQL function is enough. |
