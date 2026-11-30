"""The only place documents SQL lives. Every read filters with core.can_read_entity."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.sdk import execute, fetch_all, fetch_one, fetch_val

_DOC_COLS = """d.id, d.workspace_id, d.project_id, d.folder_id, d.name, d.mime_type, d.size_bytes, d.status,
               d.scan_status, d.uploaded_by, u.display_name as uploader_name, d.created_at, d.updated_at"""
_FOLDER_COLS = "f.id, f.workspace_id, f.project_id, f.parent_id, f.name, f.created_by, f.created_at, f.updated_at"


async def project_in_workspace(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> bool:
    return bool(await fetch_val(conn, "select exists (select 1 from core.projects where id = :p and workspace_id = :w)",
                                p=project_id, w=workspace_id))


# --------------------------------------------------------------------------- folders
async def list_folders(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                       project_id: uuid.UUID | None) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_FOLDER_COLS} from documents.folders f
            where f.workspace_id = :w and core.can_read_entity(f.workspace_id, f.project_id, :v)
              and f.project_id is not distinct from cast(:p as uuid)
            order by lower(f.name), f.id""",
        w=workspace_id, v=viewer_id, p=project_id,
    )


async def get_folder(conn: AsyncConnection, workspace_id: uuid.UUID, folder_id: uuid.UUID,
                     viewer_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(
        conn,
        f"""select {_FOLDER_COLS} from documents.folders f
            where f.id = :id and f.workspace_id = :w and core.can_read_entity(f.workspace_id, f.project_id, :v)""",
        id=folder_id, w=workspace_id, v=viewer_id,
    )


async def folder_ancestors(conn: AsyncConnection, folder_id: uuid.UUID) -> list[uuid.UUID]:
    """Ids of `folder_id` and every folder above it (bounded to stop on corrupt data)."""
    rows = await fetch_all(
        conn,
        """with recursive up(id, parent_id, depth) as (
             select id, parent_id, 0 from documents.folders where id = :f
             union all
             select f.id, f.parent_id, up.depth + 1 from documents.folders f join up on f.id = up.parent_id
             where up.depth < 100)
           select id from up""",
        f=folder_id,
    )
    return [r["id"] for r in rows]


async def insert_folder(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                        parent_id: uuid.UUID | None, name: str, created_by: uuid.UUID) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """insert into documents.folders (workspace_id, project_id, parent_id, name, created_by)
           values (:w, :p, :parent, :n, :u)
           returning id, workspace_id, project_id, parent_id, name, created_by, created_at, updated_at""",
        w=workspace_id, p=project_id, parent=parent_id, n=name, u=created_by,
    )
    assert row is not None
    return row


async def sibling_name_taken(conn: AsyncConnection, *, workspace_id: uuid.UUID, parent_id: uuid.UUID | None,
                             name: str, exclude_id: uuid.UUID | None = None) -> bool:
    return bool(await fetch_val(
        conn,
        """select exists (select 1 from documents.folders where workspace_id = :w
             and parent_id is not distinct from cast(:p as uuid) and lower(name) = lower(:n)
             and id is distinct from cast(:x as uuid))""",
        w=workspace_id, p=parent_id, n=name, x=exclude_id,
    ))


async def update_folder(conn: AsyncConnection, folder_id: uuid.UUID, *, name: str,
                        parent_id: uuid.UUID | None) -> dict[str, Any]:
    row = await fetch_one(
        conn,
        """update documents.folders set name = :n, parent_id = :p where id = :id
           returning id, workspace_id, project_id, parent_id, name, created_by, created_at, updated_at""",
        id=folder_id, n=name, p=parent_id,
    )
    assert row is not None
    return row


async def folder_is_empty(conn: AsyncConnection, folder_id: uuid.UUID) -> bool:
    return bool(await fetch_val(
        conn,
        """select not exists (select 1 from documents.folders where parent_id = :f)
              and not exists (select 1 from documents.documents where folder_id = :f and deleted_at is null)""",
        f=folder_id,
    ))


async def delete_folder(conn: AsyncConnection, folder_id: uuid.UUID) -> None:
    await execute(conn, "delete from documents.folders where id = :f", f=folder_id)


# --------------------------------------------------------------------------- documents
async def list_documents(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                         project_id: uuid.UUID | None, folder_id: uuid.UUID | None, q: str | None,
                         after: tuple[str, uuid.UUID] | None, limit: int) -> list[dict[str, Any]]:
    """Ready documents in one folder (or the root when folder_id is None) of one scope (workspace or project).
    A search term ignores the folder and searches the whole scope."""
    return await fetch_all(
        conn,
        f"""select {_DOC_COLS}, lower(d.name) as sort_name
            from documents.documents d left join core.users u on u.id = d.uploaded_by
            where d.workspace_id = :w and d.deleted_at is null and d.status = 'ready'
              and core.can_read_entity(d.workspace_id, d.project_id, :v)
              and d.project_id is not distinct from cast(:p as uuid)
              and (cast(:q as text) is not null or d.folder_id is not distinct from cast(:f as uuid))
              and (cast(:q as text) is null or d.name ilike '%' || cast(:q as text) || '%')
              and (cast(:an as text) is null or (lower(d.name), d.id) > (cast(:an as text), cast(:ai as uuid)))
            order by lower(d.name), d.id limit :n""",
        w=workspace_id, v=viewer_id, p=project_id, f=folder_id, q=q or None,
        an=after[0] if after else None, ai=after[1] if after else None, n=limit,
    )


async def recent_documents(conn: AsyncConnection, *, workspace_id: uuid.UUID, viewer_id: uuid.UUID,
                           limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        f"""select {_DOC_COLS} from documents.documents d left join core.users u on u.id = d.uploaded_by
            where d.workspace_id = :w and d.deleted_at is null and d.status = 'ready'
              and core.can_read_entity(d.workspace_id, d.project_id, :v)
            order by d.created_at desc, d.id desc limit :n""",
        w=workspace_id, v=viewer_id, n=limit,
    )


async def get_document(conn: AsyncConnection, workspace_id: uuid.UUID, document_id: uuid.UUID,
                       viewer_id: uuid.UUID) -> dict[str, Any] | None:
    """A live document the viewer may read. Pending/failed uploads are visible only to their uploader."""
    return await fetch_one(
        conn,
        f"""select {_DOC_COLS}, d.storage_path from documents.documents d
            left join core.users u on u.id = d.uploaded_by
            where d.id = :id and d.workspace_id = :w and d.deleted_at is null
              and core.can_read_entity(d.workspace_id, d.project_id, :v)
              and (d.status = 'ready' or d.uploaded_by = :v)""",
        id=document_id, w=workspace_id, v=viewer_id,
    )


async def insert_document(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID | None,
                          folder_id: uuid.UUID | None, name: str, mime_type: str, size_bytes: int,
                          storage_path: str, uploaded_by: uuid.UUID) -> uuid.UUID:
    doc_id = await fetch_val(
        conn,
        """insert into documents.documents (workspace_id, project_id, folder_id, name, mime_type, size_bytes,
             storage_path, uploaded_by)
           values (:w, :p, :f, :n, :m, :s, :sp, :u) returning id""",
        w=workspace_id, p=project_id, f=folder_id, n=name, m=mime_type, s=size_bytes, sp=storage_path, u=uploaded_by,
    )
    assert isinstance(doc_id, uuid.UUID)
    return doc_id


async def set_status(conn: AsyncConnection, document_id: uuid.UUID, *, status: str, scan_status: str) -> None:
    await execute(conn, "update documents.documents set status = :s, scan_status = :sc where id = :id",
                  id=document_id, s=status, sc=scan_status)


async def update_document(conn: AsyncConnection, document_id: uuid.UUID, *, name: str,
                          folder_id: uuid.UUID | None) -> None:
    await execute(conn, "update documents.documents set name = :n, folder_id = :f where id = :id",
                  id=document_id, n=name, f=folder_id)


async def soft_delete(conn: AsyncConnection, document_id: uuid.UUID) -> None:
    await execute(conn, "update documents.documents set deleted_at = now() where id = :id and deleted_at is null",
                  id=document_id)


# --------------------------------------------------------------------------- links + search
async def resolve(conn: AsyncConnection, workspace_id: uuid.UUID, ids: list[uuid.UUID],
                  viewer_id: uuid.UUID) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select d.id, d.workspace_id, d.project_id, d.name, d.mime_type, d.size_bytes, d.status
           from documents.documents d
           where d.workspace_id = :w and d.id = any(:ids) and d.deleted_at is null and d.status = 'ready'
             and core.can_read_entity(d.workspace_id, d.project_id, :v)""",
        w=workspace_id, ids=ids, v=viewer_id,
    )


async def search(conn: AsyncConnection, workspace_ids: list[uuid.UUID], q: str, viewer_id: uuid.UUID,
                 limit: int) -> list[dict[str, Any]]:
    return await fetch_all(
        conn,
        """select d.id, d.workspace_id, d.project_id, d.name, d.mime_type, d.size_bytes, d.status
           from documents.documents d
           where d.workspace_id = any(:ws) and d.deleted_at is null and d.status = 'ready'
             and d.name ilike '%' || :q || '%'
             and core.can_read_entity(d.workspace_id, d.project_id, :v)
           order by d.created_at desc limit :n""",
        ws=workspace_ids, q=q, v=viewer_id, n=limit,
    )


# --------------------------------------------------------------------------- purge
async def storage_paths(conn: AsyncConnection, workspace_id: uuid.UUID) -> list[str]:
    rows = await fetch_all(conn, "select storage_path from documents.documents where workspace_id = :w",
                           w=workspace_id)
    return [r["storage_path"] for r in rows]


async def purge(conn: AsyncConnection, workspace_id: uuid.UUID) -> None:
    await execute(conn, "delete from documents.documents where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from documents.folders where workspace_id = :w", w=workspace_id)
    await execute(conn, "delete from documents.onedrive_folders where workspace_id = :w", w=workspace_id)


async def take_expired(conn: AsyncConnection, *, trash_days: int, pending_hours: int,
                       limit: int = 500) -> list[str]:
    """Delete rows that left the trash window or never finished uploading; return their storage paths.
    Only workspaces with the module enabled are touched."""
    rows = await fetch_all(
        conn,
        """delete from documents.documents d
           using core.workspace_modules m
           where m.workspace_id = d.workspace_id and m.module_key = 'documents' and m.enabled
             and d.id in (
               select id from documents.documents
               where (deleted_at is not null and deleted_at < now() - make_interval(days => :td))
                  or (status <> 'ready' and created_at < now() - make_interval(hours => :ph))
               limit :n)
           returning d.storage_path""",
        td=trash_days, ph=pending_hours, n=limit,
    )
    return [r["storage_path"] for r in rows]


# --------------------------------------------------------------------------- OneDrive project folders
async def project_name(conn: AsyncConnection, workspace_id: uuid.UUID, project_id: uuid.UUID) -> str | None:
    v = await fetch_val(conn, "select name from core.projects where id = :p and workspace_id = :w",
                        p=project_id, w=workspace_id)
    return str(v) if v is not None else None


async def get_onedrive_folder(conn: AsyncConnection, project_id: uuid.UUID) -> dict[str, Any] | None:
    return await fetch_one(conn, "select * from documents.onedrive_folders where project_id = :p", p=project_id)


async def upsert_onedrive_folder(conn: AsyncConnection, *, workspace_id: uuid.UUID, project_id: uuid.UUID,
                                 drive_id: str, item_id: str, path: str, web_url: str | None,
                                 created_by: uuid.UUID) -> dict[str, Any]:
    row = await fetch_one(conn, """
        insert into documents.onedrive_folders (workspace_id, project_id, drive_id, item_id, path, web_url, created_by)
        values (:w, :p, :d, :i, :path, :url, :by)
        on conflict (project_id) do update set drive_id = excluded.drive_id, item_id = excluded.item_id,
            path = excluded.path, web_url = excluded.web_url
        returning *""", w=workspace_id, p=project_id, d=drive_id, i=item_id, path=path, url=web_url, by=created_by)
    assert row is not None
    return row
