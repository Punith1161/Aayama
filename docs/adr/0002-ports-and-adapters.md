# ADR-0002: Ports and adapters per module, registry-resolved, tool-enforced boundaries

- **Status:** Accepted (implemented on `main`)
- **Date:** 2026-11-30
- Shaped by skill: engineering:architecture

## Context

Modules must be "independent but connectable" (§8): built on separate branches, enabled per workspace,
and able to call each other without importing each other's internals. The working agreement (§0.4)
requires boundaries enforced by tooling, not memory.

## Decision

**Contract.** A module exposes exactly two public things: its manifest (`modules/<key>/module.yaml`,
schema in `core/manifest.py`) and its backend index `modules/<key>/backend/__init__.py`, which exports
`module = BackendModule(...)` (`core/module_api.py`):

| Field | Purpose |
|---|---|
| `router` | FastAPI `APIRouter`, mounted at `/api/v1/workspaces/{workspace_id}` behind `module_guard` |
| `port` | Public service object other modules call via `ctx.port("<key>")` / `registry.get_port("<key>")` |
| `event_handlers` | `"type@version"` or `"*"` → handler; must be listed in `events_consumed` |
| `linkables` | entity type → resolver; must match `linkable:<type>` in `capabilities_provided` |
| `search` | search provider used by `/api/v1/search` |
| `actions` | automation actions; must be listed in `actions_provided` |
| `on_install`, `on_purge` | lifecycle hooks per workspace |
| `project_stats` | progress numbers for the project list |
| `jobs` | `ScheduledJob(handler, every_minutes)` |

**Layers inside a module:** `router.py` (HTTP only) → `service.py` (use cases) → `domain.py` (pure rules)
→ `repository.py` (SQL) ; `ports.py` (public interface, a `Protocol` + implementation); `events.py`
(handlers). The timeline module is the reference.

**Ports via the registry.** `ModuleRegistry` instantiates nothing itself; it stores the `port` object the
module exported and hands it out by key. Callers depend on the `Protocol`, so a module can later be
replaced by an HTTP client implementing the same port without changing callers (§17 stage 3).
`get_port` returns `None` when a module is not installed; callers must handle that and should check
`ctx.module_enabled(key)`.

**Kernel surface.** Modules import the kernel only from `aayama_api.sdk` (re-exports of `ModuleContext`,
`BackendModule`, `publish`, `Event`, db helpers, HTTP helpers, errors, `Money`, storage, slugs,
`ScheduledJob`, `registered_actions`, `module_enabled`, …).

**Enforcement.**

- Backend: `scripts/gen-importlinter.py` generates `apps/api/.importlinter` with three contract kinds —
  kernel never imports `modules`; modules never import `aayama_api.core|main|settings` (only `sdk`); each
  module may not import another module's non-index submodules. CI runs `lint-imports`.
- Frontend: `eslint.config.mjs` uses `eslint-plugin-boundaries`: a `modules/*/frontend` element may not
  import the `app` element or another module; `packages/ui` may not import app, sdk or modules.
- Registry startup validation fails fast on undeclared handlers, actions or linkables.
- Migration ownership: `scripts/check-migrations.mjs`.

## Consequences

- Modules can be developed and merged independently; a missing module simply yields `get_port() is None`.
- The SDK becomes the stability boundary: breaking it breaks every module, so it is kept small.
- Ports are in-process Python objects with no versioning mechanism yet; breaking port changes need the
  same "new version, keep old one for a minor release" discipline as events (§8.3 rule 4) by convention.
- `docs/module-graph.md` (generated dependency graph, §8.3) is _planned_; not generated yet.

## Alternatives considered

| Option | Why not |
|---|---|
| Direct imports between modules | Couples deploy units and branches; impossible to extract later. |
| Dependency-injection container library | The registry plus FastAPI `Depends` covers the need with less machinery. |
| Events only (no ports) | Some reads must be synchronous (e.g. invoices validating a client id via `ClientsPort`). |
| Convention-only boundaries | §0.4 requires tooling; conventions erode on parallel branches. |
