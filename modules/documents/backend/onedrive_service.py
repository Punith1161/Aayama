"""Project documents stored in OneDrive.

Authorisation is two-layered: the caller needs the documents capability on the project
(`ctx.ensure(..., project_id=...)`), and every OneDrive item id they send must sit inside that
project's mapped folder (checked by walking parent ids in Graph), so knowing an item id from another
project, another folder of the drive or another drive never grants access.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any
from urllib.parse import quote

from aayama_api.sdk import (
    DomainError,
    ModuleContext,
    NotFound,
    StorageError,
    ValidationFailed,
    check_upload,
)

from . import repository
from .onedrive import ROOT_FOLDER, Graph, check_item_id, ensure_inside, ensure_path, safe_name
from .schemas import (
    Crumb,
    DriveFolderCreate,
    DriveItem,
    DriveLink,
    DriveListing,
    DriveRename,
    DriveReplaceRequest,
    DriveUploadRequest,
    DriveUploadSession,
    OneDriveFolderRef,
    OneDriveStatus,
)

PROVIDER = "onedrive"
CHUNK_SIZE = 10 * 320 * 1024        # Graph requires multiples of 320 KiB for non-final chunks
IMAGE_EXT = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg")


class OneDriveNotConnected(DomainError):
    status, code, title = 409, "onedrive-not-connected", "OneDrive is not connected"


# --------------------------------------------------------------------------- plumbing
def _port(ctx: ModuleContext) -> Any:
    port = ctx.port("connectivity")
    if port is None:
        raise OneDriveNotConnected("The connectivity module is not installed")
    return port


async def _project(ctx: ModuleContext, project_id: uuid.UUID) -> str:
    name = await repository.project_name(ctx.conn, ctx.workspace.id, project_id)
    if name is None:
        raise NotFound("Project not found")
    return name


async def _graph(ctx: ModuleContext) -> Graph:
    port = _port(ctx)
    info = await port.connection(ctx.conn, ctx.workspace.id, PROVIDER)
    drive_id = (info.settings or {}).get("drive_id") if info else None
    if info is None or not drive_id:
        raise OneDriveNotConnected("OneDrive is not connected. A manager can connect it in Settings → Connectivity")

    async def token(force: bool) -> str:
        return str(await port.access_token(ctx.conn, ctx.workspace.id, PROVIDER, force_refresh=force))

    return Graph(token, str(drive_id))


def folder_segments(workspace_name: str, project_name: str) -> list[str]:
    return [ROOT_FOLDER, safe_name(workspace_name, "Workspace"), safe_name(project_name, "Project")]


async def _root(ctx: ModuleContext, g: Graph, project_id: uuid.UUID, *, relink: bool = False) -> dict[str, Any]:
    """The project's folder mapping, created in OneDrive on first use (or when the drive changed)."""
    project_name = await _project(ctx, project_id)
    mapping = await repository.get_onedrive_folder(ctx.conn, project_id)
    if mapping and mapping["workspace_id"] == ctx.workspace.id and mapping["drive_id"] == g.drive_id and not relink:
        return mapping
    segments = folder_segments(ctx.workspace.name, project_name)
    folder = await ensure_path(g, segments)
    return await repository.upsert_onedrive_folder(
        ctx.conn, workspace_id=ctx.workspace.id, project_id=project_id, drive_id=g.drive_id, item_id=folder["id"],
        path="/" + "/".join(segments), web_url=folder.get("webUrl"), created_by=ctx.actor.id)


def _item(raw: dict[str, Any]) -> DriveItem:
    is_folder = "folder" in raw
    modified = raw.get("lastModifiedDateTime")
    by = ((raw.get("lastModifiedBy") or {}).get("user") or {}).get("displayName")
    return DriveItem(
        id=raw["id"], name=raw.get("name", ""), kind="folder" if is_folder else "file", size=raw.get("size"),
        mime_type=None if is_folder else (raw.get("file") or {}).get("mimeType"),
        child_count=(raw.get("folder") or {}).get("childCount") if is_folder else None,
        modified_at=datetime.fromisoformat(modified.replace("Z", "+00:00")) if modified else None,
        modified_by=by, web_url=raw.get("webUrl"),
    )


def _ref(mapping: dict[str, Any]) -> OneDriveFolderRef:
    return OneDriveFolderRef(path=mapping["path"], web_url=mapping.get("web_url"))


async def _inside(ctx: ModuleContext, g: Graph, project_id: uuid.UUID,
                  item_id: str) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, str]]]:
    """(mapping, item, chain) for an item that must be inside the project's folder."""
    check_item_id(item_id)
    mapping = await _root(ctx, g, project_id)
    item, chain = await ensure_inside(g, mapping["item_id"], item_id)
    return mapping, item, chain


async def _target_folder(ctx: ModuleContext, g: Graph, project_id: uuid.UUID,
                         parent_id: str | None) -> tuple[dict[str, Any], str]:
    mapping = await _root(ctx, g, project_id)
    if not parent_id or parent_id == mapping["item_id"]:
        return mapping, mapping["item_id"]
    _, item, _ = await _inside(ctx, g, project_id, parent_id)
    if "folder" not in item:
        raise ValidationFailed("Choose a folder")
    return mapping, item["id"]


def _not_root(mapping: dict[str, Any], item: dict[str, Any]) -> None:
    if item["id"] == mapping["item_id"]:
        raise ValidationFailed("The project folder itself can't be changed here")


# --------------------------------------------------------------------------- use cases
async def status(ctx: ModuleContext, project_id: uuid.UUID) -> OneDriveStatus:
    await ctx.ensure("document.read", project_id=project_id)
    await _project(ctx, project_id)
    port = ctx.port("connectivity")
    info = await port.connection(ctx.conn, ctx.workspace.id, PROVIDER) if port else None
    if info is None:
        return OneDriveStatus(connected=False)
    mapping = await repository.get_onedrive_folder(ctx.conn, project_id)
    usable = mapping is not None and mapping["drive_id"] == (info.settings or {}).get("drive_id")
    return OneDriveStatus(connected=True, account=info.account_email,
                          message=None if info.status == "connected" else "OneDrive reported a problem. "
                          "A manager can test the connection in Settings → Connectivity",
                          folder=_ref(mapping) if mapping and usable else None)


async def list_items(ctx: ModuleContext, project_id: uuid.UUID, folder_id: str | None) -> DriveListing:
    await ctx.ensure("document.read", project_id=project_id)
    g = await _graph(ctx)
    mapping = await _root(ctx, g, project_id)
    root_crumb = Crumb(id=mapping["item_id"], name=mapping["path"].rsplit("/", 1)[-1])
    if folder_id and folder_id != mapping["item_id"]:
        _, folder, chain = await _inside(ctx, g, project_id, folder_id)
        if "folder" not in folder:
            raise NotFound("Folder not found")
        crumbs = [root_crumb, *[Crumb(**c) for c in chain], Crumb(id=folder["id"], name=folder.get("name", ""))]
        raw = await g.children(folder["id"])
    else:
        try:
            raw = await g.children(mapping["item_id"])
        except NotFound:
            # The project folder was deleted or moved out in OneDrive: create it again.
            mapping = await _root(ctx, g, project_id, relink=True)
            root_crumb = Crumb(id=mapping["item_id"], name=mapping["path"].rsplit("/", 1)[-1])
            raw = await g.children(mapping["item_id"])
        crumbs = [root_crumb]
    items = sorted((_item(r) for r in raw if "folder" in r or "file" in r),
                   key=lambda i: (i.kind != "folder", i.name.lower()))
    return DriveListing(folder=crumbs[-1], breadcrumbs=crumbs, items=items, root=_ref(mapping))


async def relink(ctx: ModuleContext, project_id: uuid.UUID) -> OneDriveFolderRef:
    await ctx.ensure("document.update", project_id=project_id)
    g = await _graph(ctx)
    mapping = await _root(ctx, g, project_id, relink=True)
    await ctx.audit("documents.onedrive_relinked", "project", project_id, {"path": mapping["path"]})
    return _ref(mapping)


async def create_folder(ctx: ModuleContext, project_id: uuid.UUID, body: DriveFolderCreate) -> DriveItem:
    await ctx.ensure("document.create", project_id=project_id)
    name = safe_name(body.name, "")
    if not name:
        raise ValidationFailed("Enter a folder name OneDrive accepts")
    g = await _graph(ctx)
    _, parent_id = await _target_folder(ctx, g, project_id, body.parent_id)
    return _item(await g.create_folder(parent_id, name))


def _check_file(mime_type: str, size_bytes: int) -> None:
    try:
        check_upload(mime_type, size_bytes)   # same MIME allow-list and 25 MB cap as other documents
    except StorageError as exc:
        raise ValidationFailed(str(exc)) from exc


def _session(raw: dict[str, Any]) -> DriveUploadSession:
    url = raw.get("uploadUrl")
    if not isinstance(url, str) or not url.startswith("https://"):
        raise ValidationFailed("OneDrive did not return an upload URL")
    exp = raw.get("expirationDateTime")
    return DriveUploadSession(upload_url=url, chunk_size=CHUNK_SIZE,
                              expires_at=datetime.fromisoformat(exp.replace("Z", "+00:00")) if exp else None)


async def start_upload(ctx: ModuleContext, project_id: uuid.UUID, body: DriveUploadRequest) -> DriveUploadSession:
    await ctx.ensure("document.create", project_id=project_id)
    _check_file(body.mime_type, body.size_bytes)
    name = safe_name(body.name, "")
    if not name:
        raise ValidationFailed("That file name can't be used in OneDrive")
    g = await _graph(ctx)
    _, parent_id = await _target_folder(ctx, g, project_id, body.parent_id)
    raw = await g.call("POST", f"{g.items(parent_id)}:/{quote(name)}:/createUploadSession",
                       json={"item": {"@microsoft.graph.conflictBehavior": "rename", "name": name}},
                       not_found="Folder not found")
    return _session(raw)


async def start_replace(ctx: ModuleContext, project_id: uuid.UUID, item_id: str,
                        body: DriveReplaceRequest) -> DriveUploadSession:
    await ctx.ensure("document.update", project_id=project_id)
    _check_file(body.mime_type, body.size_bytes)
    g = await _graph(ctx)
    mapping, item, _ = await _inside(ctx, g, project_id, item_id)
    _not_root(mapping, item)
    if "file" not in item:
        raise ValidationFailed("Only files can be replaced")
    raw = await g.call("POST", g.items(item["id"]) + "/createUploadSession",
                       json={"item": {"@microsoft.graph.conflictBehavior": "replace"}})
    return _session(raw)


async def download(ctx: ModuleContext, project_id: uuid.UUID, item_id: str) -> DriveLink:
    await ctx.ensure("document.read", project_id=project_id)
    g = await _graph(ctx)
    _, item, _ = await _inside(ctx, g, project_id, item_id)
    url = item.get("@microsoft.graph.downloadUrl")
    if "file" not in item or not url:
        raise ValidationFailed("Only files can be downloaded")
    return DriveLink(url=url, kind="download")


async def preview(ctx: ModuleContext, project_id: uuid.UUID, item_id: str) -> DriveLink:
    await ctx.ensure("document.read", project_id=project_id)
    g = await _graph(ctx)
    _, item, _ = await _inside(ctx, g, project_id, item_id)
    if "file" not in item:
        raise ValidationFailed("Only files can be previewed")
    mime = (item.get("file") or {}).get("mimeType") or ""
    url = item.get("@microsoft.graph.downloadUrl")
    if url and (mime.startswith("image/") or item.get("name", "").lower().endswith(IMAGE_EXT)):
        return DriveLink(url=url, kind="image")
    try:
        raw = await g.call("POST", g.items(item["id"]) + "/preview", json={})
    except DomainError:
        raw = {}
    if isinstance(raw.get("getUrl"), str) and raw["getUrl"].startswith("https://"):
        return DriveLink(url=raw["getUrl"], kind="embed")
    return DriveLink(url=url or "", kind="none")


async def rename(ctx: ModuleContext, project_id: uuid.UUID, item_id: str, body: DriveRename) -> DriveItem:
    await ctx.ensure("document.update", project_id=project_id)
    name = safe_name(body.name, "", max_len=255)
    if not name:
        raise ValidationFailed("Enter a name OneDrive accepts")
    g = await _graph(ctx)
    mapping, item, _ = await _inside(ctx, g, project_id, item_id)
    _not_root(mapping, item)
    raw = await g.call("PATCH", g.items(item["id"]),
                       json={"name": name, "@microsoft.graph.conflictBehavior": "fail"})
    return _item(raw)


async def delete(ctx: ModuleContext, project_id: uuid.UUID, item_id: str) -> None:
    await ctx.ensure("document.delete", project_id=project_id)
    g = await _graph(ctx)
    mapping, item, _ = await _inside(ctx, g, project_id, item_id)
    _not_root(mapping, item)
    await g.call("DELETE", g.items(item["id"]))       # goes to the OneDrive recycle bin
    await ctx.audit("documents.onedrive_deleted", "project", project_id,
                    {"name": item.get("name"), "kind": "folder" if "folder" in item else "file"})
