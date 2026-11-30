# ADR-0004: Capability-based permissions, API-enforced, RLS as read-only second line

- **Status:** Accepted (implemented on `main`)
- **Date:** 2026-11-30
- Shaped by skill: engineering:architecture (security review lens from engineering:code-review)

## Context

§6 defines three scopes (organisation → workspace → project), named capabilities, a single `Authorizer`,
RLS helper functions as a second line of defence, and a permission-matrix test. Modules add their own
capabilities (`task.create`, `invoice.send`, …) without editing kernel code. Personal workspaces must be
invisible to organisation admins (§14). Guests see only projects they are added to (§3).

## Decision

### Capabilities and the policy table

`core/permissions/policies.py` is the only place roles map to capabilities. A `Capability` has a `scope`
(`org`, `workspace`, `project`, `entity`), the minimum role(s), `manager_override` and `mutates`.
`decide(cap, roles)` is pure:

1. If `mutates` and the workspace is archived and scope ≠ `org` → **deny** (archived = read-only).
2. `org` scope → org role ∈ allowed set.
3. `workspace` scope → workspace role rank ≥ minimum.
4. `project` scope, or `entity` scope on a row inside a project → workspace managers allowed when
   `manager_override`; otherwise project role rank ≥ minimum.
5. `entity` scope outside a project → workspace role rank ≥ minimum.

Core capabilities:

| Capability | Rule |
|---|---|
| `org.read` | owner, admin, member, guest |
| `org.members.read` | owner, admin, member |
| `org.update`, `org.members.manage`, `org.codes.manage`, `org.workspaces.create`, `org.audit.read` | owner, admin |
| `org.delete`, `org.transfer` | owner |
| `workspace.read`, `workspace.members.read` | viewer+ |
| `workspace.modules.request`, `project.create`, `link.create`, `link.delete` | editor+ |
| `workspace.update`, `.archive`, `.delete`, `.modules.manage`, `.members.manage`, `.audit.read` | manager |
| `project.read` | project viewer+ (managers override) |
| `project.update`, `project.members.manage`, `project.transfer`, `project.delete` | project owner (managers override) |

### Default mapping for module permissions

A module lists permissions in `module.yaml`; the registry turns each into an `entity` capability with
`manager_override=True` (`module_capability`):

| Permission suffix | Workspace rows (no project) | Project rows | Mutates |
|---|---|---|---|
| `.read` | viewer | viewer | no |
| `.delete`, `.manage`, `.approve` | editor | lead | yes |
| anything else (`.create`, `.update`, `.assign`, …) | editor | contributor | yes |

A manifest entry may override either minimum: `{ key: invoice.send, min_workspace_role: manager, min_project_role: lead }`.
Registering the same key twice with different rules fails startup.

### Role resolution (SQL helpers, `20261130000100_core_rls.sql`)

- `core.org_role(org, user)` — membership in a non-deleted organisation.
- `core.workspace_role(ws, user)` — explicit `workspace_members` row (for org workspaces only while the
  user is still owner/admin/member of the org); otherwise **org owner/admin ⇒ implicit `manager`** of
  every organisation workspace. Org members see only workspaces they were added to. Personal workspaces
  only ever have explicit members, and `add_member` refuses personal workspaces, so they stay private.
- `core.project_role(project, user)` — explicit project membership (user must still be in the org);
  workspace managers resolve to at least `lead`.
- `core.can_read_entity(ws, project, user)` — project rows need project viewer+, workspace rows need
  workspace membership. Modules must use it in every list/search/linkable query.

Org role → default workspace role when granted access: owner/admin → manager, member → editor
(`ORG_ROLE_TO_WS_ROLE`); explicit overrides are flagged `role_overridden` and survive org role changes.

### Guests

Guests are organisation members with role `guest`. They never receive `workspace_members` rows (joining
with a guest code or demoting to guest removes them), so `workspace_role` is null. They reach a workspace
only through `project_members`; `module_guard`, `/links` and `/search` accept "member of the workspace
**or** viewer on one of its projects". Inside a project, the project role decides. Outside guests (people
in no organisation) are not supported — open question 1.

### Authorizer and routes

`Authorizer` (`core/permissions/authorizer.py`) loads org/workspace/project roles in one SQL round trip
per (actor, resource) per request and caches them. `require("cap")` builds the resource from path params;
modules call `ctx.ensure("cap", project_id=…)`. Denials return **404** when the caller cannot see the
resource at all (no project role and not a manager; no workspace role and not in a project; no org role
for org-scoped caps), otherwise **403**. The frontend asks `GET /workspaces/{id}/permissions[?project_id=]`
for the capability list and uses `usePermission` purely as a UI hint.

### RLS: read-only for `authenticated`, all writes through the API

Every `core` and `timeline` table has RLS enabled. `authenticated` gets `SELECT` grants and
`FOR SELECT` policies built on the helpers above; there are **no** insert/update/delete policies, and
`join_codes`, `join_code_attempts`, `idempotency_keys`, `outbox`, `processed_events` are not even
selectable. `core.job_runs` has no grant to `authenticated`. The API connects with a privileged database
role and enforces capabilities itself.

Why:

1. **One source of truth for writes.** Business rules (owner invariants, cascades on module disable,
   audit, outbox events, idempotency, rate limits) live in services. Duplicating them as RLS write
   policies would drift.
2. **Events and audit must be in the write transaction.** A browser writing via PostgREST would bypass
   the outbox and the audit log.
3. **Defence in depth.** If the anon key leaks or someone points supabase-js at the database, they can
   only read what the user could read anyway; they cannot write.
4. **Testable.** `tests/test_rls.py` impersonates users with `set local role authenticated` and JWT
   claims; `tests/test_permission_matrix.py` checks `decide` over every role combination.

### Module changes by members

Members (workspace editors) hold `workspace.modules.request`, not `.manage`: their toggles create
`core.module_change_requests` that managers approve (assumption 5, DECISIONS i).

## Consequences

- Adding a module permission is a manifest line; no kernel edit.
- Managers can do everything in every project of their workspace (owner-only project actions included).
  Project owners who are not managers cannot be overruled by leads.
- Archiving a workspace freezes all module writes in one rule; personal views (dashboard layout, nav)
  stay editable because those routes require only `workspace.read`.
- The web app must not use supabase-js for data. Exposing the `core` schema over PostgREST is not needed
  (RUNBOOK).
- RLS helpers are `SECURITY DEFINER`; they must keep `set search_path` pinned.

## Alternatives considered

| Option | Why not |
|---|---|
| RLS as the only enforcement (Supabase-style) | Business invariants and outbox/audit coupling are awkward in policies; harder to test per capability. |
| Role checks inline in routes (`if role == …`) | §6 forbids scattered `if`s; impossible to enumerate for the matrix test. |
| External policy engine (OPA/Cedar) | Extra infrastructure; the table is small and pure-Python testable. |
| Full read/write RLS + API with user-scoped connections | Doubles the work; the API would need per-request `set role` and JWT claims on every pooled connection. |
