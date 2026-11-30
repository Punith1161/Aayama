# Module: projects

Projects with exactly one owner and role-based members (§5). Unusual shape: **the data and API live in
the kernel** (`core.projects`, `core.project_members`, `core/routers/projects.py`,
`core/services/projects.py`) because other modules hold foreign keys to `core.projects` (§8.3 rule 3).
The module folder (`modules/projects/`) contains only the manifest and the frontend; enabling it per
workspace switches the feature on.

## Manifest summary (`modules/projects/module.yaml`)

| Field | Value |
|---|---|
| key / version | `projects` / `1.0.0` |
| category | `work` |
| system | no |
| requires / optional_with | — / `tasks, clients, worklogs` |
| scopes | `workspace` |
| workspace_types | `personal, organisation` |
| recommended_for | `office, freelance` |
| capabilities_provided | `linkable:project`, `search:provider` (implemented by core, not a module backend) |
| events_emitted | `project.created@1`, `project.status_changed@1`, `project.member_added@1`, `project.owner_changed@1`, `project.deleted@1` |
| events_consumed | — |
| nav | `Projects` → `projects`, icon `folder-kanban`, order 10 |
| permissions | `[]` (project capabilities are core: see below) |
| database_schema | `core` |

## Routes

API (core router, prefix `/api/v1/workspaces/{workspace_id}/projects`) — see [API.md](../API.md#projects-core-routes-projects-module-must-be-enabled-for-listcreate):
list, create (Idempotency-Key), by-slug, get (ETag), patch (If-Match), delete, transfer owner
(`PUT …/owner`), list/add/remove members. List and create return 404 `module-disabled` when the module is
off; the other routes do not check (see DECISIONS, discrepancies).

Web (`modules/projects/frontend`, via the catch-all route):

| URL | View |
|---|---|
| `/w/[ws]/projects` | list: status filter, owner avatar, member stack (4 + count), progress bar, create dialog (`project.create`), Pico empty state |
| `/w/[ws]/projects/[slug]` | detail: Overview (linked items, activity), module-contributed tabs (`projectTabs` from enabled modules), Members, Settings (`project.update`, sends `If-Match`) |
| `/w/[ws]/projects/[slug]/<tab>` | tab deep link |

Old project slugs are resolved through `core.slug_redirects` and replaced client-side.

## Events emitted

All published by `core/services/projects.py` with `workspace_id` set.

| Event | Payload | When |
|---|---|---|
| `project.created@1` | `project_id, name, owner_id` | create |
| `project.status_changed@1` | `project_id, from, to, name` | PATCH changes `status` |
| `project.member_added@1` | `project_id, user_id, role` | a new member is added (not on role change) |
| `project.owner_changed@1` | `project_id, from, to` | ownership transferred |
| `project.deleted@1` | `project_id` | delete (hard delete; module rows FK'd with `on delete cascade` go too) |

Events do not include a `path`, so timeline entries for projects are not clickable yet.

## Port

None. Other modules use `core.projects` directly through the allowed FK and the SQL helpers
(`core.has_project_role`, `core.can_read_entity`). Modules contribute progress via
`BackendModule.project_stats` → `{project_id: {total, done, overdue}}`, summed into `progress` on the list.

## Linkables and search

Core resolves `project` entities (`core/services/links.py`): visible when the viewer has project viewer+;
path `projects/<slug>`. `/api/v1/search` matches `name ilike %q%`. Neither checks whether the Projects
module is enabled.

## Widgets

| id | Title | Size (default / min / max) | Content |
|---|---|---|---|
| `projects.active` | Active projects | 6×4 / 4×3 / 12×8 | projects with status `active`, owner avatar, progress |
| `projects.my_projects` | My projects | 4×4 / 3×3 / 8×8 | projects where the user is owner or a member above viewer |

## Permissions

| Capability | Who |
|---|---|
| `project.create` | workspace editor+ |
| `project.read` | project viewer+, workspace managers |
| `project.update`, `project.members.manage`, `project.transfer`, `project.delete` | project owner, workspace managers |

Rules: a project always has an owner who is a member with role `owner` (DB-enforced); owner role changes
only via transfer; members must have workspace access or be organisation guests; a person who owns
projects cannot be removed from the workspace/organisation until ownership is transferred. When an
editor creates a project for someone else, the creator is added as `lead`.

Tests: `apps/api/tests/test_projects.py` (roles and visibility, transfer blocks owner removal, DB owner
invariant, ETag + idempotency).
