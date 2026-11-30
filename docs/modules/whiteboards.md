# Whiteboards (`whiteboards`)

Opt-in collaboration module (not pre-ticked by any template). Infinite-canvas boards built on
[tldraw](https://tldraw.dev) 5.x, scoped to a workspace or a project.

- Schema: `whiteboards.boards` (migration `20261209000000_whiteboards_init.sql`).
- Permissions: `whiteboard.read` (viewer), `whiteboard.create`, `whiteboard.update` (editor / project
  contributor), `whiteboard.delete` (editor / project lead). All checks are project-aware.
- Capabilities: `linkable:whiteboard` (path `whiteboards/<id>`, icon `pen-tool`), `search:provider` (title).
- Nav `whiteboards`; project tab `whiteboards`.

## Storage and concurrency

`snapshot` holds the tldraw document snapshot (`{"document": getSnapshot(editor.store).document}`) as jsonb;
per-user session state (camera, selection) is not stored. `revision` starts at 1 and increments on every
snapshot save; it is exposed as the ETag `"<revision>"`.

- `PUT …/snapshot` **requires** `If-Match` (428 without) and returns 412 when the revision moved on.
  The update is a compare-and-swap on `revision` under a row lock, so concurrent saves cannot both win.
- Snapshots over **5 MB** (compact JSON) are rejected with **413** `payload-too-large`.
- `thumbnail_svg` (optional, ≤ 512 KB, must start with `<svg`/`<?xml`) is rendered via `<img src="data:…">`,
  so scripts inside it never execute.
- Renaming/moving (`PATCH`) does not bump `revision`, so it never invalidates an open editor.

## Events

| Event | When | Payload |
|---|---|---|
| `whiteboard.created@1` | board created | `whiteboard_id, title, project_id, path` |
| `whiteboard.updated@1` | snapshot saved — **at most once per 10 minutes per board** (`last_event_at`) | same |
| `whiteboard.deleted@1` | board deleted (also audited) | same |

## Routes (under `/api/v1/workspaces/{ws}`)

| Method | Path | Capability | Notes |
|---|---|---|---|
| GET | `/whiteboards` | read | `project_id`, `q` (title), cursor pagination; no snapshot in items |
| POST | `/whiteboards` | create | `{title, project_id?}`; `Idempotency-Key` supported |
| GET | `/whiteboards/{id}` | read | full board + `ETag: "<revision>"` |
| PATCH | `/whiteboards/{id}` | update | `{title?, project_id?}` |
| PUT | `/whiteboards/{id}/snapshot` | update | `{snapshot, thumbnail_svg?}` + `If-Match` → `{revision}` + new ETag |
| DELETE | `/whiteboards/{id}` | delete | |

No public port. `on_purge` deletes every board of the workspace.

## Frontend

- `<Tldraw>` lives in `frontend/canvas.tsx`, loaded with `next/dynamic(…, { ssr: false })`, and imports
  `tldraw/tldraw.css`.
- Autosave: user document changes are debounced ~1.5 s and sent with `If-Match`; the header shows
  Saving / Saved / Unsaved / error. A 412 stops autosave and shows "This board changed elsewhere — reload".
- Users without `whiteboard.update` get `editor.updateInstanceState({ isReadonly: true })`.
- Linked items for a board are available from the "Linked items" popover (`LinkedItemsPanel`, type `whiteboard`).

## tldraw licence

tldraw requires a **licence key for production use** (without one it shows a "made with tldraw"
watermark and the licence terms apply). Set `NEXT_PUBLIC_TLDRAW_LICENSE_KEY` in the web app's environment;
the canvas passes it as the `licenseKey` prop when present. Development works without a key.
