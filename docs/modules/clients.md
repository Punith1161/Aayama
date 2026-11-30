# Clients (`clients`)

The people and companies a workspace bills. Category `money`, schema `clients`, migration range `20261211000000`.
Workspace-scoped (rows have no `project_id`); visibility is workspace membership via `core.can_read_entity`.

## Data

* `clients.clients` — name, company, email, phone, billing_address, tax_id, `currency char(3)`,
  `default_rate_minor bigint` (nullable, per hour), `payment_terms_days int` (default 15), notes, `archived_at`.
* `clients.client_contacts` — people at a client (name, email, phone, role).

RLS: read-only for `authenticated` (`core.can_read_entity(workspace_id, null)`); writes only through the API.

## Permissions

| Capability | Default |
|---|---|
| `client.read` | workspace viewer |
| `client.create`, `client.update` | workspace editor |
| `client.delete` | workspace editor |

## Routes (`/api/v1/workspaces/{ws}`)

| Method | Path | Notes |
|---|---|---|
| GET | `/clients?q=&include_archived=&cursor=&limit=` | name-ordered cursor pagination; `q` matches name/company/email |
| GET | `/clients/recent?limit=` | most recently updated (widget) |
| POST | `/clients` | `Idempotency-Key` supported; optional `contacts[]`; currency defaults to the workspace currency |
| GET | `/clients/{id}` | detail with contacts; returns `ETag` |
| PATCH | `/clients/{id}` | partial; `If-Match` honoured; `archived: true/false`; `default_rate_minor: null` clears |
| DELETE | `/clients/{id}` | audited (`client.deleted`) |
| POST/PATCH/DELETE | `/clients/{id}/contacts[/{contactId}]` | requires `client.update` |

## Port — `ctx.port("clients")` (`ClientsPort`)

```python
async def get_client(conn, workspace_id, client_id) -> dict | None
async def get_clients(conn, workspace_id, client_ids) -> dict[UUID, dict]      # batch, archived included
async def list_clients(conn, workspace_id, *, viewer_id=None, q=None, include_archived=False, limit=100) -> list[dict]
```

Each dict is exactly `{id, name, email, currency, payment_terms_days, billing_address}`. `get_client` also returns
archived clients (so existing invoices still resolve) and returns `None` for ids of another workspace.
`list_clients` filters by `core.can_read_entity` when `viewer_id` is passed.

## Events

| Event | Payload |
|---|---|
| `client.created@1` | `client_id, name, email, currency, path` |
| `client.updated@1` | `client_id, name, email, currency, path, changed[], archived` |

`path` is `clients?client=<id>`.

## Links, search, purge

* `linkable:client` — resolves to `EntitySummary(type="client", path="clients?client=<id>", icon="users")`.
* `search:provider` — name / company / email.
* `on_purge` deletes all clients and contacts of the workspace. The kernel refuses to purge Clients while a
  dependent module (Invoices) still has data, so invoices are purged first.

## Frontend

Page `clients` (list with search + archived toggle; `?client=<id>` opens the detail with contacts, notes,
Linked items and Activity). Widget `clients.recent`.
