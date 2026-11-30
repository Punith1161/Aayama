"""Use cases: authorise → repository → storage → events → audit."""

from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import (
    Conflict,
    DomainError,
    EntitySummary,
    ModuleContext,
    NotFound,
    PreconditionFailed,
    StorageError,
    ValidationFailed,
    check_upload,
    clamp_limit,
    decode_cursor,
    encode_cursor,
    etag_of,
    get_storage,
    object_path,
)

from . import domain, repository
from .scanning import get_scanner
from .schemas import (
    Document,
    DocumentPage,
    DocumentUpdate,
    DownloadLink,
    Folder,
    FolderCreate,
    FolderUpdate,
    UploadRequest,
    UploadTarget,
    UploadTicket,
)

log = logging.getLogger(__name__)

TRASH_DAYS = 30
PENDING_HOURS = 24


class StorageUnavailable(DomainError):
    status, code, title = 503, "storage-unavailable", "File storage is unavailable. Try again shortly"


def document_etag(doc: dict[str, Any] | Document) -> str:
    d = doc.model_dump() if isinstance(doc, Document) else doc
    return etag_of(d["id"], d["updated_at"])


# --------------------------------------------------------------------------- scope helpers
async def _check_project(ctx: ModuleContext, project_id: uuid.UUID | None) -> None:
    if project_id is not None and not await repository.project_in_workspace(ctx.conn, ctx.workspace.id, project_id):
        raise NotFound("Project not found")


async def _visible_folder(ctx: ModuleContext, folder_id: uuid.UUID) -> dict[str, Any]:
    folder = await repository.get_folder(ctx.conn, ctx.workspace.id, folder_id, ctx.actor.id)
    if folder is None:
        raise NotFound("Folder not found")
    return folder


async def _scope_from_folder(ctx: ModuleContext, folder_id: uuid.UUID | None,
                             project_id: uuid.UUID | None) -> uuid.UUID | None:
    """A child lives in its folder's scope; an explicit project_id must agree with it."""
    if folder_id is None:
        await _check_project(ctx, project_id)
        return project_id
    folder = await _visible_folder(ctx, folder_id)
    if project_id is not None and folder["project_id"] != project_id:
        raise ValidationFailed("That folder belongs to a different project")
    scope: uuid.UUID | None = folder["project_id"]
    return scope


# --------------------------------------------------------------------------- folders
async def list_folders(ctx: ModuleContext, project_id: uuid.UUID | None) -> list[Folder]:
    await ctx.ensure("document.read", project_id=project_id)
    await _check_project(ctx, project_id)
    rows = await repository.list_folders(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id,
                                         project_id=project_id)
    return [Folder.model_validate(r) for r in rows]


async def create_folder(ctx: ModuleContext, body: FolderCreate) -> Folder:
    project_id = await _scope_from_folder(ctx, body.parent_id, body.project_id)
    await ctx.ensure("document.create", project_id=project_id)
    name = domain.clean_name(body.name)
    if not name:
        raise ValidationFailed("Folder name is required")
    if await repository.sibling_name_taken(ctx.conn, workspace_id=ctx.workspace.id, parent_id=body.parent_id,
                                           name=name):
        raise Conflict("A folder with that name already exists here")
    row = await repository.insert_folder(ctx.conn, workspace_id=ctx.workspace.id, project_id=project_id,
                                         parent_id=body.parent_id, name=name, created_by=ctx.actor.id)
    return Folder.model_validate(row)


async def update_folder(ctx: ModuleContext, folder_id: uuid.UUID, body: FolderUpdate) -> Folder:
    folder = await _visible_folder(ctx, folder_id)
    await ctx.ensure("document.update", project_id=folder["project_id"])
    name = domain.clean_name(body.name) if body.name is not None else folder["name"]
    if not name:
        raise ValidationFailed("Folder name is required")
    parent_id = folder["parent_id"]
    if "parent_id" in body.model_fields_set:
        parent_id = body.parent_id
        if parent_id is not None:
            parent = await _visible_folder(ctx, parent_id)
            if parent["project_id"] != folder["project_id"]:
                raise ValidationFailed("Folders can only move within the same project")
            if domain.would_create_cycle(folder_id, parent_id, await repository.folder_ancestors(ctx.conn, parent_id)):
                raise ValidationFailed("A folder can't be moved into itself or one of its subfolders")
    if await repository.sibling_name_taken(ctx.conn, workspace_id=ctx.workspace.id, parent_id=parent_id, name=name,
                                           exclude_id=folder_id):
        raise Conflict("A folder with that name already exists here")
    row = await repository.update_folder(ctx.conn, folder_id, name=name, parent_id=parent_id)
    return Folder.model_validate(row)


async def delete_folder(ctx: ModuleContext, folder_id: uuid.UUID) -> None:
    folder = await _visible_folder(ctx, folder_id)
    await ctx.ensure("document.delete", project_id=folder["project_id"])
    if not await repository.folder_is_empty(ctx.conn, folder_id):
        raise Conflict("Only empty folders can be deleted. Move or delete what's inside first")
    await repository.delete_folder(ctx.conn, folder_id)
    await ctx.audit("documents.folder_deleted", "folder", folder_id, {"name": folder["name"]})


# --------------------------------------------------------------------------- documents
async def list_documents(ctx: ModuleContext, *, project_id: uuid.UUID | None, folder_id: uuid.UUID | None,
                         q: str | None, cursor: str | None, limit: int | None) -> DocumentPage:
    await ctx.ensure("document.read", project_id=project_id)
    await _check_project(ctx, project_id)
    n = clamp_limit(limit, default=50, maximum=200)
    after = decode_cursor(cursor)
    try:
        after_key = (after[0], uuid.UUID(after[1])) if after else None
    except (IndexError, ValueError) as exc:
        raise ValidationFailed("Invalid cursor") from exc
    rows = await repository.list_documents(
        ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id, project_id=project_id,
        folder_id=folder_id, q=(q or "").strip() or None, after=after_key, limit=n + 1,
    )
    items = [Document.model_validate(r) for r in rows[:n]]
    nxt = encode_cursor(rows[n - 1]["sort_name"], rows[n - 1]["id"]) if len(rows) > n else None
    return DocumentPage(items=items, next_cursor=nxt)


async def recent(ctx: ModuleContext, limit: int | None) -> list[Document]:
    await ctx.ensure("document.read")
    rows = await repository.recent_documents(ctx.conn, workspace_id=ctx.workspace.id, viewer_id=ctx.actor.id,
                                             limit=clamp_limit(limit, default=8, maximum=50))
    return [Document.model_validate(r) for r in rows]


async def _visible_document(ctx: ModuleContext, document_id: uuid.UUID) -> dict[str, Any]:
    doc = await repository.get_document(ctx.conn, ctx.workspace.id, document_id, ctx.actor.id)
    if doc is None:
        raise NotFound("Document not found")
    return doc


async def get_document(ctx: ModuleContext, document_id: uuid.UUID) -> Document:
    doc = await _visible_document(ctx, document_id)
    await ctx.ensure("document.read", project_id=doc["project_id"])
    return Document.model_validate(doc)


async def start_upload(ctx: ModuleContext, body: UploadRequest) -> UploadTicket:
    project_id = await _scope_from_folder(ctx, body.folder_id, body.project_id)
    await ctx.ensure("document.create", project_id=project_id)
    name = domain.clean_name(body.name)
    if not name:
        raise ValidationFailed("File name is required")
    try:
        check_upload(body.mime_type, body.size_bytes)
    except StorageError as exc:
        raise ValidationFailed(str(exc)) from exc
    path = object_path(ctx.workspace.id, "documents", name)
    doc_id = await repository.insert_document(
        ctx.conn, workspace_id=ctx.workspace.id, project_id=project_id, folder_id=body.folder_id, name=name,
        mime_type=body.mime_type, size_bytes=body.size_bytes, storage_path=path, uploaded_by=ctx.actor.id,
    )
    try:
        signed = await get_storage().signed_upload(domain.BUCKET, path)
    except StorageError as exc:
        log.warning("documents: signed upload failed", extra={"error": str(exc)})
        raise StorageUnavailable() from exc
    doc = await _visible_document(ctx, doc_id)
    return UploadTicket(document=Document.model_validate(doc),
                        upload=UploadTarget(url=signed.url, token=signed.token, path=signed.path,
                                            expires_in=signed.expires_in))


async def complete_upload(ctx: ModuleContext, document_id: uuid.UUID) -> Document:
    doc = await _visible_document(ctx, document_id)
    await ctx.ensure("document.create", project_id=doc["project_id"])
    if doc["status"] == "ready":
        return Document.model_validate(doc)          # idempotent retry
    if doc["uploaded_by"] != ctx.actor.id:
        raise NotFound("Document not found")
    if doc["status"] == "failed":
        raise Conflict("This upload failed. Upload the file again")
    scan = await get_scanner().scan(domain.BUCKET, doc["storage_path"], doc["mime_type"])
    status = "failed" if scan == "infected" else "ready"
    await repository.set_status(ctx.conn, document_id, status=status, scan_status=scan)
    if status == "ready":
        await ctx.publish("document.uploaded", {
            "document_id": str(document_id), "name": doc["name"], "project_id": _s(doc["project_id"]),
            "folder_id": _s(doc["folder_id"]), "mime_type": doc["mime_type"], "size_bytes": doc["size_bytes"],
            "path": domain.doc_path(document_id),
        })
    else:
        await ctx.audit("documents.upload_rejected", "document", document_id, {"scan_status": scan})
    return Document.model_validate(await _visible_document(ctx, document_id))


async def download_link(ctx: ModuleContext, document_id: uuid.UUID, *, attachment: bool) -> DownloadLink:
    doc = await _visible_document(ctx, document_id)
    await ctx.ensure("document.read", project_id=doc["project_id"])
    if doc["status"] != "ready" or doc["scan_status"] == "infected":
        raise Conflict("This file isn't available for download")
    try:
        url = await get_storage().signed_download(domain.BUCKET, doc["storage_path"],
                                                  doc["name"] if attachment else None)
    except StorageError as exc:
        raise StorageUnavailable() from exc
    return DownloadLink(url=url, expires_in=300)


async def update_document(ctx: ModuleContext, document_id: uuid.UUID, body: DocumentUpdate,
                          if_match: str | None) -> Document:
    doc = await _visible_document(ctx, document_id)
    await ctx.ensure("document.update", project_id=doc["project_id"])
    if doc["status"] != "ready":
        raise Conflict("Finish the upload before renaming or moving this file")
    if if_match and if_match.strip() not in ("*", document_etag(doc)):
        raise PreconditionFailed()
    name = domain.clean_name(body.name) if body.name is not None else doc["name"]
    if not name:
        raise ValidationFailed("File name is required")
    folder_id = doc["folder_id"]
    if "folder_id" in body.model_fields_set:
        folder_id = body.folder_id
        if folder_id is not None:
            folder = await _visible_folder(ctx, folder_id)
            if folder["project_id"] != doc["project_id"]:
                raise ValidationFailed("Files can only move to folders in the same project")
    await repository.update_document(ctx.conn, document_id, name=name, folder_id=folder_id)
    return Document.model_validate(await _visible_document(ctx, document_id))


async def delete_document(ctx: ModuleContext, document_id: uuid.UUID) -> None:
    doc = await _visible_document(ctx, document_id)
    await ctx.ensure("document.delete", project_id=doc["project_id"])
    await repository.soft_delete(ctx.conn, document_id)
    if doc["status"] == "ready":
        await ctx.publish("document.deleted", {
            "document_id": str(document_id), "name": doc["name"], "project_id": _s(doc["project_id"]),
            "path": domain.doc_path(document_id),
        })
    await ctx.audit("documents.deleted", "document", document_id, {"name": doc["name"]})


# --------------------------------------------------------------------------- links, search, purge, jobs
def _summary(r: dict[str, Any]) -> EntitySummary:
    return EntitySummary(type="document", id=r["id"], workspace_id=r["workspace_id"], project_id=r["project_id"],
                         title=r["name"], subtitle=f"{r['mime_type']} · {_human_size(r['size_bytes'])}",
                         path=domain.doc_path(r["id"]), icon="file-text", status=r["status"])


async def resolve_documents(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                            viewer_id: uuid.UUID) -> list[EntitySummary]:
    return [_summary(r) for r in await repository.resolve(conn, workspace_id, ids, viewer_id)]


async def search_documents(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                           limit: int) -> list[EntitySummary]:
    if not q.strip():
        return []
    return [_summary(r) for r in await repository.search(conn, workspace_ids, q.strip(), viewer_id, limit)]


async def on_purge(conn: AsyncConnection, workspace_id: uuid.UUID, _actor: uuid.UUID | None) -> None:
    paths = await repository.storage_paths(conn, workspace_id)
    await repository.purge(conn, workspace_id)
    await _delete_objects(paths)


async def purge_expired(conn: AsyncConnection) -> int:
    """Scheduled: permanently remove files deleted more than 30 days ago and abandoned uploads."""
    paths = await repository.take_expired(conn, trash_days=TRASH_DAYS, pending_hours=PENDING_HOURS)
    await _delete_objects(paths)
    return len(paths)


async def _delete_objects(paths: list[str]) -> None:
    for i in range(0, len(paths), 100):
        try:
            await get_storage().delete(domain.BUCKET, paths[i:i + 100])
        except StorageError:  # orphaned objects are harmless (private bucket); never block a purge
            log.warning("documents: storage delete failed", extra={"count": len(paths[i:i + 100])})


def _s(v: Any) -> str | None:
    return str(v) if v is not None else None


def _human_size(n: int) -> str:
    size = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{n} B"
