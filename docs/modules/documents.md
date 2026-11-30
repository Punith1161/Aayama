# Documents (`documents`)

Folders and file uploads, scoped to the workspace or to a project. Phase 7.

## Storage setup (required in each Supabase project)

Files live in the Supabase Storage bucket **`documents`**, which must be created **private**
(Dashboard → Storage → New bucket → name `documents`, *Public bucket* off). No storage policies for
`anon`/`authenticated` are needed: the API signs every upload and download with the service-role key.

- Object path: `<workspace_id>/documents/<uuid>/<safe file name>` (from `object_path`).
- Upload/download URLs are signed and expire after **5 minutes**.
- MIME allow-list and the 25 MB cap come from the kernel `check_upload` (images, PDF, text, Office,
  zip, audio, video). The frontend repeats the check for fast feedback; the server is authoritative.
- Virus scanning: `modules.documents.backend.set_scanner(VirusScanner)` installs a provider. Until one
  is configured every upload is recorded with `scan_status = 'skipped'`. A scanner returning
  `infected` marks the upload `failed`; it can never be downloaded.

## Upload flow

1. `POST /documents/uploads` `{name, mime_type, size_bytes, folder_id?, project_id?}` → validates,
   creates a `pending` row, returns `{document, upload: {url, token, path, expires_in}}`.
2. Browser `PUT`s the file bytes to `upload.url` with the file's `Content-Type` (XHR, for progress).
3. `POST /documents/{id}/complete` (uploader only, idempotent) → runs the scan hook, marks `ready`,
   emits `document.uploaded@1`.

Pending/failed uploads are visible only to their uploader and are removed (row + object) after 24 h by
the `documents.purge_expired` job, which also permanently removes files soft-deleted more than 30 days ago.

## Routes (under `/api/v1/workspaces/{workspace_id}`)

| Method | Path | Capability |
|---|---|---|
| GET | `/documents/folders?project_id=` | document.read |
| POST | `/documents/folders` (Idempotency-Key) | document.create |
| PATCH | `/documents/folders/{id}` `{name?, parent_id?}` — rejects moves into itself/descendants (422) | document.update |
| DELETE | `/documents/folders/{id}` — only empty folders (409 otherwise) | document.delete |
| GET | `/documents?project_id=&folder_id=&q=&cursor=&limit=` — ready files in one folder of one scope; `q` searches the whole scope | document.read |
| GET | `/documents/recent?limit=` | document.read |
| POST | `/documents/uploads` (Idempotency-Key) | document.create |
| GET | `/documents/{id}` (ETag) | document.read |
| POST | `/documents/{id}/complete` | document.create |
| GET | `/documents/{id}/download?disposition=inline|attachment` → `{url, expires_in: 300}` | document.read |
| PATCH | `/documents/{id}` `{name?, folder_id?}` (If-Match) | document.update |
| DELETE | `/documents/{id}` — soft delete | document.delete |

Project-scoped rows (`project_id` set) follow project access; folders and files can only move within
their own scope. All reads use `core.can_read_entity`.

## Events

| Event | Payload |
|---|---|
| `document.uploaded@1` | `document_id, name, project_id, folder_id, mime_type, size_bytes, path` |
| `document.deleted@1` | `document_id, name, project_id, path` |

`path` is `documents?doc=<id>` (opens the preview).

## Port

`DocumentsPort.summaries(conn, workspace_id, ids, viewer_id) -> list[EntitySummary]`.

## Integrations

- Linkable type `document`; search provider (file name).
- Project tab `documents`; widget `documents.recent`.
- `on_purge` deletes all rows and their storage objects.
