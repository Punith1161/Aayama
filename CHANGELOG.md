# Changelog

All notable changes to this project are documented here. Format:
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning: [SemVer](https://semver.org/)
for the platform, with each module versioned in its `module.yaml`.

## [Unreleased]

### Added
- Engineering documentation: `docs/ARCHITECTURE.md`, ADRs 0001–0007, `docs/DATA_MODEL.md`,
  `docs/API.md`, `docs/DESIGN_SYSTEM.md`, `docs/RUNBOOK.md`, `docs/runbook-restore.md`,
  `docs/runbook-incident.md`, `docs/modules/projects.md`, `docs/modules/timeline.md`,
  `docs/DECISIONS.md`, and this changelog.
- Kernel extension points for modules: scheduled jobs (`ScheduledJob`, `core.job_runs`, advisory-lock
  runner, `python -m aayama_api.cli list-jobs | run-job | drain-outbox | replay-dead-letters`), file
  storage Strategy (Supabase Storage or in-memory double; signed URLs, MIME/size checks), automation
  action registry (`actions_provided`, `registered_actions()`), `module_enabled()` for handlers/jobs.
- SDK additions: `record_redirect`, `resolve_redirect`, `module_manifests()`; `tldraw` dependency for the
  upcoming Whiteboards module.
- **Timeline module 1.0.0**: activity feed projected from every domain event (`*` consumer, idempotent on
  `event_id`), `timeline` schema with project-aware RLS, `GET /workspaces/{id}/timeline` with cursor
  pagination and entity/project filters, Activity page, Recent activity widget, `TimelinePort`.
- **Foundation (phases 0–2)**:
  - Supabase SQL migrations for the `core` schema: UUIDv7 ids, single-owner invariants (deferred
    project-owner check), RLS helper functions and read-only policies on every table.
  - FastAPI modular monolith: module registry (manifest validation, dependency graph, ports, event
    subscriptions), table-driven capability policy + `Authorizer`, transactional outbox with idempotent
    consumers and dead-lettering, RFC 7807 errors, ETags, idempotency keys, cursor pagination, JSON logs
    with request ids, security headers, `/healthz` and `/readyz`.
  - Organisations with hashed, rate-limited, rotatable join codes, approval flow and email invitations.
  - Workspaces (personal/organisation), slug history redirects, module enable/disable/purge with
    dependency cascade and change requests, archive/delete/restore.
  - Projects with owner, members, roles and ownership transfer (**Projects module 1.0.0** frontend).
  - Per-user dashboard layouts (schema v2, migrated on read), presets, navigation preferences.
  - Generic links between entities and cross-module search.
  - Next.js 15 web shell: Supabase auth (magic link, Google), module SDK, sidebar, workspace switcher,
    command palette with quick capture, editable dashboard grid with undo/redo and keyboard moves,
    workspace settings (general, modules, members, layout), Pico tour.
  - Boundary tooling (import-linter generator, ESLint boundaries, migration ownership check), CI,
    Dockerfiles, docker-compose, deploy workflow; API tests incl. permission matrix and RLS.

### Changed
- `.importlinter` is generated in CI instead of committed (avoids conflicts between parallel module
  branches).
- `.gitignore` covers `node_modules` symlinks and local `.claude` worktrees.

### Known gaps
- See `docs/DECISIONS.md` §B (e.g. `/onboarding`, `/join`, `/account`, `/o/…` web routes not built yet).
