# Mailbox (`mailbox`)

Manual message logging with personal sorting rules and project linking. Phase 7.
IMAP/Gmail sync comes later behind the existing `mail_sync` feature flag; until then the UI shows a
disabled "Connect account — coming soon" state. `mail_accounts` currently only label addresses
(manual entry); the sync worker will attach to them.

## Privacy model

- A message is **private to its owner** (the person who logged it) by default — workspace managers
  cannot read it either.
- When the owner links it to a project (`project_id`), everyone who can read that project can read it.
  Unlinking (or deleting the project) makes it private again.
- Only the owner can change category/read state, link/unlink or delete a message (others get 403 if they
  can read it, 404 otherwise). Linking requires `mail.update` (contributor) in the target project.
- Read predicate (SQL, RLS and every list/search/linkable query):
  `(owner_id = viewer and core.can_read_entity(ws, null, viewer)) or (project_id is not null and core.can_read_entity(ws, project_id, viewer))`.
- Event payloads feed the Timeline, which is readable by the whole workspace for unscoped events, so
  events for **unlinked** messages carry no subject/title (only ids, category, direction, path).

## Category rules

Personal rules `(field from|subject|body, contains, category, position)`. On create, if no category is
given, the first rule (by `position`, then creation time) whose field contains the text
(case-insensitive) decides the category; otherwise `inbox`. Categories: `inbox`, `important`,
`follow_up`, `later`, `archived`.

## Routes (under `/api/v1/workspaces/{workspace_id}`)

| Method | Path | Capability |
|---|---|---|
| GET | `/mailbox/messages?category=&unread=&q=&project_id=&cursor=&limit=` — without `project_id`: my mailbox; with it: messages linked to that project | mail.read |
| GET | `/mailbox/counts` → per-category total/unread + overall unread (excl. archived) | mail.read |
| POST | `/mailbox/messages` (Idempotency-Key) — log a message; rules applied when `category` is omitted | mail.create |
| GET | `/mailbox/messages/{id}` | mail.read |
| PATCH | `/mailbox/messages/{id}` `{category?, is_read?, project_id?}` (owner only) | mail.update |
| DELETE | `/mailbox/messages/{id}` (owner only, audited) | mail.delete |
| GET/POST | `/mailbox/rules` | mail.read / mail.create |
| PATCH/DELETE | `/mailbox/rules/{id}` | mail.update / mail.delete |
| GET/POST | `/mailbox/accounts` | mail.read / mail.create |
| DELETE | `/mailbox/accounts/{id}` | mail.delete |

## Events

| Event | Payload |
|---|---|
| `mail.logged@1` | `mail_id, project_id, path, direction, category` (+ `title` only when linked to a project) |
| `mail.categorised@1` | `mail_id, project_id, path, category, previous, source (rule|manual)`, `rule_id` for rules (+ `title` when linked) |

`path` is `mailbox?mail=<id>`.

## Port

`MailboxPort.summaries(conn, workspace_id, ids, viewer_id) -> list[EntitySummary]` (visibility enforced).

## Integrations

Linkable type `mail`; search provider (subject, sender); widget `mailbox.unread` (count + latest 5);
project tab `mail`; `on_purge` deletes messages, rules and accounts.
