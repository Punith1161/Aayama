from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, idempotent, module_context, set_etag

from . import service
from .onedrive_router import router as onedrive_router
from .schemas import (
    Document,
    DocumentPage,
    DocumentUpdate,
    DownloadLink,
    Folder,
    FolderCreate,
    FolderUpdate,
    UploadRequest,
    UploadTicket,
)

router = APIRouter()
router.include_router(onedrive_router)   # registered first: its paths never overlap the routes below
ctx_dep = module_context("documents")


# --------------------------------------------------------------------------- folders
@router.get("/documents/folders", response_model=list[Folder])
async def list_folders(project_id: uuid.UUID | None = None, ctx: ModuleContext = Depends(ctx_dep)) -> list[Folder]:
    await ctx.ensure("document.read", project_id=project_id)
    return await service.list_folders(ctx, project_id)


@router.post("/documents/folders", status_code=201, response_model=Folder)
async def create_folder(body: FolderCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Folder:
    await ctx.ensure("document.read", project_id=body.project_id)
    result = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_folder(ctx, body))
    return Folder.model_validate(result)


@router.patch("/documents/folders/{folder_id}", response_model=Folder)
async def update_folder(folder_id: uuid.UUID, body: FolderUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Folder:
    await ctx.ensure("document.read")
    return await service.update_folder(ctx, folder_id, body)


@router.delete("/documents/folders/{folder_id}", status_code=204)
async def delete_folder(folder_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("document.read")
    await service.delete_folder(ctx, folder_id)
    return Response(status_code=204)


# --------------------------------------------------------------------------- documents
@router.get("/documents", response_model=DocumentPage)
async def list_documents(
    project_id: uuid.UUID | None = None, folder_id: uuid.UUID | None = None, q: str | None = Query(None, max_length=200),
    cursor: str | None = None, limit: int | None = Query(None, ge=1, le=200), ctx: ModuleContext = Depends(ctx_dep),
) -> DocumentPage:
    await ctx.ensure("document.read", project_id=project_id)
    return await service.list_documents(ctx, project_id=project_id, folder_id=folder_id, q=q, cursor=cursor,
                                        limit=limit)


@router.get("/documents/recent", response_model=list[Document])
async def recent(limit: int | None = Query(None, ge=1, le=50), ctx: ModuleContext = Depends(ctx_dep)) -> list[Document]:
    await ctx.ensure("document.read")
    return await service.recent(ctx, limit)


@router.post("/documents/uploads", status_code=201, response_model=UploadTicket)
async def start_upload(body: UploadRequest, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> UploadTicket:
    await ctx.ensure("document.read", project_id=body.project_id)
    result = await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.start_upload(ctx, body))
    return UploadTicket.model_validate(result)


@router.get("/documents/{document_id}", response_model=Document)
async def get_document(document_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Document:
    await ctx.ensure("document.read")
    doc = await service.get_document(ctx, document_id)
    set_etag(response, service.document_etag(doc))
    return doc


@router.post("/documents/{document_id}/complete", response_model=Document)
async def complete(document_id: uuid.UUID, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> Document:
    await ctx.ensure("document.read")
    doc = await service.complete_upload(ctx, document_id)
    set_etag(response, service.document_etag(doc))
    return doc


@router.get("/documents/{document_id}/download", response_model=DownloadLink)
async def download(document_id: uuid.UUID, disposition: Literal["inline", "attachment"] = "attachment",
                   ctx: ModuleContext = Depends(ctx_dep)) -> DownloadLink:
    await ctx.ensure("document.read")
    return await service.download_link(ctx, document_id, attachment=disposition == "attachment")


@router.patch("/documents/{document_id}", response_model=Document)
async def update_document(document_id: uuid.UUID, body: DocumentUpdate, request: Request, response: Response,
                          ctx: ModuleContext = Depends(ctx_dep)) -> Document:
    await ctx.ensure("document.read")
    doc = await service.update_document(ctx, document_id, body, request.headers.get("if-match"))
    set_etag(response, service.document_etag(doc))
    return doc


@router.delete("/documents/{document_id}", status_code=204)
async def delete_document(document_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("document.read")
    await service.delete_document(ctx, document_id)
    return Response(status_code=204)
