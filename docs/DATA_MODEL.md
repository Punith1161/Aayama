# Data model

Source of truth: `supabase/migrations/*.sql`. This page summarises the schemas on `main`
(`20261130000000_core_init`, `…000100_core_rls`, `…000200_core_jobs`, `20261201000000_timeline_init`).

Conventions everywhere: primary keys `uuid default core.uuid_v7()`; timestamps `timestamptz`; calendar
dates `date`; money `bigint` minor units + `char(3)` currency; `updated_at` maintained by
`core.touch_updated_at()` triggers where present; RLS enabled on every table (ADR-0004).

## 1. `core` schema

### 1.1 Identity, organisations, workspaces

```mermaid
erDiagram
  auth_users ||--|| users : "id (trigger creates row)"
  users ||--o{ organisations : "owner_id"
  organisations ||--o{ organisation_members : ""
  users ||--o{ organisation_members : ""
  organisations ||--o{ join_codes : ""
  users ||--o{ join_codes : "created_by"
  organisations ||--o{ join_requests : ""
  join_codes |o--o{ join_requests : "join_code_id (set null)"
  users ||--o{ join_requests : "user_id / decided_by"
  organisations ||--o{ invitations : ""
  organisations |o--o{ workspaces : "org_id (null = personal)"
  users ||--o{ workspaces : "owner_id"
  workspaces ||--o{ workspace_members : ""
  users ||--o{ workspace_members : ""
  workspaces ||--o{ workspace_modules : ""
  workspaces ||--o{ module_change_requests : ""

  users { uuid id PK "= auth.users.id" text email "unique lower()" text display_name text avatar_url text timezone "default Asia/Kolkata" char3 currency "default INR" }
  organisations { uuid id PK text name "1..80" text slug UK "reserved check" text logo_url uuid owner_id FK timestamptz deleted_at }
  organisation_members { uuid org_id PK uuid user_id PK text role "owner|admin|member|guest" timestamptz joined_at }
  join_codes { uuid id PK uuid org_id FK text code_hash UK text code_hint text default_role "admin|member|guest" uuid_arr default_workspace_ids bool requires_approval int max_uses int use_count timestamptz expires_at "default +30d" timestamptz revoked_at }
  join_code_attempts { bigint id PK uuid user_id inet ip bool success timestamptz created_at }
  join_requests { uuid id PK uuid org_id FK uuid user_id FK uuid join_code_id FK text status "pending|approved|rejected" uuid decided_by }
  invitations { uuid id PK uuid org_id FK text email text role uuid_arr workspace_ids uuid invited_by timestamptz accepted_at timestamptz revoked_at timestamptz expires_at "default +14d" }
  workspaces { uuid id PK text type "personal|organisation" uuid org_id FK uuid owner_id FK text name "1..60" text slug UK bool slug_changed text template text color text icon text timezone char3 currency timestamptz archived_at timestamptz deleted_at }
  workspace_members { uuid workspace_id PK uuid user_id PK text role "manager|editor|viewer" bool role_overridden }
  workspace_modules { uuid workspace_id PK text module_key PK bool enabled jsonb settings text installed_version }
  module_change_requests { uuid id PK uuid workspace_id FK text module_key bool enable uuid requested_by text status }
```

`join_code_attempts` has no foreign keys (rate-limit log).

### 1.2 Projects, links, personal views

```mermaid
erDiagram
  workspaces ||--o{ projects : ""
  users ||--o{ projects : "owner_id"
  projects ||--o{ project_members : ""
  users ||--o{ project_members : ""
  workspaces ||--o{ links : ""
  users ||--o{ links : "created_by"
  users ||--o{ dashboard_layouts : ""
  workspaces ||--o{ dashboard_layouts : ""
  users ||--o{ dashboard_presets : ""
  workspaces ||--o{ dashboard_presets : ""
  users ||--o{ user_nav_preferences : ""
  workspaces ||--o{ user_nav_preferences : ""
  users ||--o| onboarding_state : ""
  users ||--o{ notifications : ""
  workspaces |o--o{ notifications : ""

  projects { uuid id PK uuid workspace_id FK uuid owner_id FK text name "1..120" text slug "unique per workspace" text status "planning|active|on_hold|completed|archived" date start_date date target_date uuid client_id "no FK (clients module)" bigint budget_minor char3 budget_currency }
  project_members { uuid project_id PK uuid user_id PK text role "owner|lead|contributor|viewer" }
  links { uuid id PK uuid workspace_id FK text source_type uuid source_id text target_type uuid target_id text relation uuid created_by }
  dashboard_layouts { uuid user_id PK uuid workspace_id PK int schema_version jsonb layout int revision "ETag" }
  dashboard_presets { uuid id PK uuid user_id FK uuid workspace_id FK text name int schema_version jsonb layout }
  user_nav_preferences { uuid user_id PK uuid workspace_id PK text_arr order_keys text_arr hidden_keys jsonb pinned bool collapsed }
  onboarding_state { uuid user_id PK int step jsonb data timestamptz completed_at }
  notifications { uuid id PK uuid user_id FK uuid workspace_id FK text type text title text body text link timestamptz read_at }
```

### 1.3 Platform plumbing (no foreign keys)

| Table | Key | Purpose |
|---|---|---|
| `outbox` | `id` | Event envelope + delivery state (`published_at`, `attempts`, `last_error`, `dead_lettered_at`); partial index on undelivered rows; `AFTER INSERT` trigger `pg_notify('aayama_outbox')` |
| `processed_events` | `(consumer, event_id)` | Per-consumer idempotency |
| `audit_log` | `id` | `org_id, workspace_id, actor_id, action, entity_type, entity_id, data jsonb, ip inet` |
| `slug_redirects` | `id`; unique `(entity_type, coalesce(parent_id,0), old_slug)` | Slug history for organisation/workspace/project/note |
| `feature_flags` | `key` | `enabled_default`; seeded with `whiteboards`, `mail_sync` |
| `feature_flag_overrides` | unique `(flag_key, coalesce(workspace_id), coalesce(user_id))` | FK to flags, workspaces, users; at least one of workspace/user |
| `idempotency_keys` | `(user_id, key)` | Stored response for `Idempotency-Key` replays |
| `job_runs` | `job_key` | Scheduled job bookkeeping (`last_started_at`, `last_finished_at`, `last_result`, `last_error`) |

Every `core` table in the original data model exists. Added beyond it: `invitations`, `join_code_attempts`, `module_change_requests`, `dashboard_presets`,
`processed_events`, `feature_flag_overrides`, `idempotency_keys`, `job_runs`).

### 1.4 SQL functions

| Function | Notes |
|---|---|
| `uuid_v7()` | UUIDv7 from `gen_random_uuid()` bytes; no extension |
| `touch_updated_at()` | trigger |
| `handle_new_auth_user()` | `SECURITY DEFINER` trigger on `auth.users` |
| `is_reserved_slug(text)` | used in slug check constraints |
| `check_project_owner()` | deferred constraint trigger (see invariants) |
| `notify_outbox()` | trigger |
| `workspace_role_rank`, `project_role_rank` | role ordering |
| `org_role`, `is_org_member`, `is_org_admin`, `workspace_role`, `is_workspace_member`, `has_workspace_role`, `project_role`, `has_project_role`, `can_read_entity`, `shares_context_with` | `SECURITY DEFINER`, `search_path = core, pg_temp`; `p_user_id` defaults to `auth.uid()` |

## 2. `timeline` schema

```mermaid
erDiagram
  core_workspaces ||--o{ entries : "workspace_id (cascade)"
  core_projects |o--o{ entries : "project_id (cascade)"
  core_users |o--o{ entries : "actor_id (set null)"
  entries { uuid id PK uuid workspace_id FK uuid project_id FK uuid event_id UK text event_type text entity_type uuid entity_id uuid actor_id FK text summary text icon text path jsonb data timestamptz occurred_at }
```

Indexes: `(workspace_id, occurred_at desc, id desc)` for the cursor feed, `(workspace_id, entity_type,
entity_id)`, partial `(project_id, occurred_at desc)`. RLS read policy
`core.can_read_entity(workspace_id, project_id)`.

## 3. Key invariants and how they are enforced

| Invariant | Enforced by |
|---|---|
| Every module row belongs to a workspace | `workspace_id not null references core.workspaces` (timeline); required by MODULE_GUIDE template. Convention, not a CI check. |
| Personal workspace has no org; organisation workspace has one | check `workspace_type_org` |
| Exactly one owner per organisation | partial unique index `organisation_single_owner`; owner change only via `PUT /organisations/{id}/owner` (service) |
| Owner cannot leave/be removed before transferring | service (`remove_member` → 409) |
| A member who owns projects cannot be removed from the org/workspace | service (409 with the project list) |
| A project always has an owner, who is a member with role `owner` | `owner_id not null` + partial unique index `project_single_owner` + deferred constraint triggers `projects_owner_invariant` / `project_members_owner_invariant` (`tests/test_projects.py` proves the DB rejects violations) |
| Project dates ordered; budget amount and currency together; budget ≥ 0 | checks `project_dates`, `project_budget_currency`, `budget_minor >= 0` |
| Project members have workspace access (or are org guests) | service `_can_join_project` |
| Slugs well-formed and not reserved; org/workspace slugs global, project slugs per workspace | check constraints + unique constraints; allocation in `core/slugs.py` |
| Workspace slug changes at most once | service (`slug_changed` flag) |
| Workspace names unique per owner / per org (case-insensitive) | service only (no DB constraint; concurrent creates could race) |
| `workspace_modules` unique per `(workspace_id, module_key)` | primary key |
| Join code stored hashed only; one pending join request per user/org; one open invitation per email/org | unique `code_hash`; partial unique indexes `join_requests_one_pending`, `invitations_open` |
| `max_uses` never exceeded | service locks the code row (`for update`) before incrementing |
| Link endpoints distinct and unique per relation | check `not (source = target)` + unique key; relation check constraint |
| Money never float | `bigint` + `char(3)` columns; `Money` type in the SDK |
| One layout per user + workspace; optimistic concurrency | primary key + `revision` compared with `If-Match` in service |
| An event is processed once per consumer | primary key `(consumer, event_id)` |
| Users not readable across tenants | RLS `users_read` via `shares_context_with` |

## 4. Planned module schemas

Each module owns a Postgres schema named by `database_schema` in its manifest; cross-schema FKs only to
`core.workspaces`, `core.users`, `core.projects`. Columns are defined by each module's migration and
documented in `docs/modules/<key>.md` when the module merges. Timestamp ranges are in `ROADMAP.md`.

| Module | Schema | Status |
|---|---|---|
| tasks (+ milestones) | `tasks` | planned — documented in docs/modules/tasks.md |
| calendar | `calendar` | planned — documented in docs/modules/calendar.md |
| notes | `notes` | planned — documented in docs/modules/notes.md |
| documents | `documents` (spec says `docs`) | planned — documented in docs/modules/documents.md |
| mailbox | `mailbox` (spec says `mail`) | planned — documented in docs/modules/mailbox.md |
| people | `people` | planned — documented in docs/modules/people.md |
| worklogs | `worklogs` (spec says `time`) | planned — documented in docs/modules/worklogs.md |
| whiteboards | `whiteboards` | planned — documented in docs/modules/whiteboards.md |
| money | `money` | planned — documented in docs/modules/money.md |
| clients | `clients` | planned — documented in docs/modules/clients.md |
| invoices | `invoices` | planned — documented in docs/modules/invoices.md |
| reimbursements | `reimbursements` | planned — documented in docs/modules/reimbursements.md |
| habits | `habits` | planned — documented in docs/modules/habits.md |
| automations | `automations` | planned — documented in docs/modules/automations.md |
| projects | `core` (tables above) | on `main` — [modules/projects.md](modules/projects.md) |
| timeline | `timeline` | on `main` — [modules/timeline.md](modules/timeline.md) |

Schema names for planned modules default to the module key (the `check-migrations.mjs` fallback); the
module branches decide the final names. See DECISIONS b and c.
