# People (`people`)

A shared contacts directory (contacts, not accounts) for **organisation workspaces only**
(`workspace_types: [organisation]`; enabling it in a personal workspace returns 422). Phase 7.

Contacts are workspace-scoped: every workspace member (and nobody else) can read them. Reads use
`core.can_read_entity(workspace_id, null, viewer)`.

## Routes (under `/api/v1/workspaces/{workspace_id}`)

| Method | Path | Capability |
|---|---|---|
| GET | `/people?q=&tag=&cursor=&limit=` — `q` matches name, email, company | person.read |
| GET | `/people/recent?limit=` | person.read |
| GET | `/people/tags` → `[{tag, count}]` | person.read |
| POST | `/people` (Idempotency-Key) — 422 bad email, 409 email already in the directory | person.create |
| POST | `/people/import` `{rows: [{full_name, email, phone, company, title, tags, notes}]}` (≤ 1000) | person.create |
| GET | `/people/{id}` (ETag) | person.read |
| PATCH | `/people/{id}` (If-Match) | person.update |
| DELETE | `/people/{id}` (audited) | person.delete |

Emails are stored lower-cased; tags are lower-cased, de-duplicated, max 20. `linked_user_id` must be a
member of the workspace.

### CSV import

The browser parses the CSV (header row; columns `name`, `email`, `phone`, `company`, `title`, `tags`
separated by `;`, `notes`; unknown columns ignored) and POSTs the rows in one batch. The server validates
every row, saves the good ones and returns `{created, ids, errors: [{row, field, message}]}` with 1-based
row numbers. Invalid emails, missing names and emails already in the directory (or repeated in the batch)
are reported per row.

## Events

| Event | Payload |
|---|---|
| `person.created@1` | `person_id, name, email, company, path` (+ `source: "import"` for imports) |
| `person.updated@1` | `person_id, name, email, company, path, changed: [field…]` |

`path` is `people?person=<id>`.

## Port

```python
port: PeoplePort = ctx.port("people")
await port.find_by_email(conn, workspace_id, "asha@example.com")
# -> {id, full_name, email, phone, company, title, tags, avatar_url, linked_user_id} | None
```

## Integrations

Linkable type `person`; search provider (name, email, company); widget `people.recent`;
`on_purge` deletes all contacts of the workspace.
