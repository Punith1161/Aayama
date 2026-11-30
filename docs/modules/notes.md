# Notes module (`notes`)

Rich-text notes (TipTap), tags, per-user favourites and Postgres full-text search.
Schema `notes` (migration `20261204000000_notes_init.sql`).

## Content safety (§14)

Notes are stored **only** as TipTap/ProseMirror JSON in `notes.content` — never HTML. The API validates every
document against an allow-list taken from StarterKit and rejects anything else with **422**:

* nodes: `doc, paragraph, text, heading, bulletList, orderedList, listItem, blockquote, codeBlock, hardBreak, horizontalRule`
* marks: `bold, italic, strike, code, link` — `link.href` must be `http(s)://` or `mailto:`
* `doc` only at the root; size ≤ 1 MB, depth ≤ 40

Unknown attributes (e.g. `onclick`, `style`, `class`, link `target`) are dropped; only `heading.level`,
`orderedList.start/type`, `codeBlock.language` and `link.href/title` are kept. `plain_text` is computed server-side
and feeds the generated `search` tsvector (title weight A, body weight B, `english` config, GIN index).

## Permissions

| Capability | Default |
|---|---|
| `note.read` | workspace viewer / project viewer (also enough to star a note) |
| `note.create`, `note.update` | workspace editor / project contributor |
| `note.delete` | workspace editor / project lead |

Project notes are visible to project members only (guests included). All reads use `core.can_read_entity`.
Favourites are personal (`note_favourites.user_id`); RLS lets each user see only their own.

## HTTP API (under `/api/v1/workspaces/{ws}`)

| Method | Path | Notes |
|---|---|---|
| GET | `/notes?q=&tag=&project_id=&favourites=&limit=&cursor=` | `q` uses `websearch_to_tsquery` (quotes, `-word`, `or`), ranked; otherwise newest edit first |
| GET | `/notes/tags` | visible tags with counts |
| POST | `/notes` | `Idempotency-Key`; `{title, content?, project_id?, tags?}`; returns `ETag` |
| GET | `/notes/by-slug/{slug}` | resolves old slugs via `core.slug_redirects`; returns `redirected: true` so the client replaces the URL |
| GET | `/notes/{id}` | `ETag` |
| PATCH | `/notes/{id}` | `{title?, content?, slug?, tags?, project_id?}`; `If-Match` → 412 on conflict |
| DELETE | `/notes/{id}` | audited |
| PUT / DELETE | `/notes/{id}/favourite` | per-user star |

**Slugs**: allocated from the title with `unique_child_slug` (4-char suffix on conflict) and kept stable on
rename. An explicit `slug` change validates the format (409 if taken) and records a redirect for the old slug.

## Events emitted

`note.created@1`, `note.updated@1`, `note.deleted@1` with payload `{note_id, title, slug, project_id, path}`
(`path` = `notes/<slug>`; `updated` adds `changed: [fields]`). Autosave sends many PATCHes; `note.updated` is
emitted at most once per save, and a burst of saves by the same person within 10 minutes is coalesced into one
event (a different editor, a slug change or a project move always emits).

## Port

`NotesPort.recent(conn, workspace_id, viewer_id, limit=10)` — recently edited visible notes (id, title, slug).

## Links, search, purge

Linkable type `note` (path `notes/<slug>`), search provider (full text + title match), `on_purge` deletes
all notes rows for the workspace.

## Frontend

`/w/[ws]/notes` (search, tag filter, favourites), `/w/[ws]/notes/[noteSlug]` editor with a keyboard-accessible
toolbar (roving tabindex), debounced autosave using ETag/If-Match (“Saving…”/“Saved”, reload prompt on 412),
tags, favourite star, editable address, Linked items. Widgets `notes.recent`, `notes.favourites`; project tab
`notes`; quick capture for text starting with `note:` or `idea:` (ideas get the `idea` tag).
