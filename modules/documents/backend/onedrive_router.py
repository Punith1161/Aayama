"""OneDrive-backed project files: /documents/onedrive/projects/{project_id}/..."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Response

from aayama_api.sdk import ModuleContext, module_context

from . import onedrive_service as svc
from .schemas import (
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

router = APIRouter(prefix="/documents/onedrive/projects/{project_id}")
ctx_dep = module_context("documents")
ItemId = str


@router.get("/status", response_model=OneDriveStatus)
async def status(project_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> OneDriveStatus:
    return await svc.status(ctx, project_id)


@router.get("/items", response_model=DriveListing)
async def list_items(project_id: uuid.UUID, folder_id: str | None = Query(None, max_length=200),
                     ctx: ModuleContext = Depends(ctx_dep)) -> DriveListing:
    return await svc.list_items(ctx, project_id, folder_id)


@router.post("/relink", response_model=OneDriveFolderRef)
async def relink(project_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> OneDriveFolderRef:
    return await svc.relink(ctx, project_id)


@router.post("/folders", status_code=201, response_model=DriveItem)
async def create_folder(project_id: uuid.UUID, body: DriveFolderCreate,
                        ctx: ModuleContext = Depends(ctx_dep)) -> DriveItem:
    return await svc.create_folder(ctx, project_id, body)


@router.post("/uploads", status_code=201, response_model=DriveUploadSession)
async def start_upload(project_id: uuid.UUID, body: DriveUploadRequest,
                       ctx: ModuleContext = Depends(ctx_dep)) -> DriveUploadSession:
    return await svc.start_upload(ctx, project_id, body)


@router.post("/items/{item_id}/content", status_code=201, response_model=DriveUploadSession)
async def replace_content(project_id: uuid.UUID, item_id: ItemId, body: DriveReplaceRequest,
                          ctx: ModuleContext = Depends(ctx_dep)) -> DriveUploadSession:
    return await svc.start_replace(ctx, project_id, item_id, body)


@router.get("/items/{item_id}/download", response_model=DriveLink)
async def download(project_id: uuid.UUID, item_id: ItemId, ctx: ModuleContext = Depends(ctx_dep)) -> DriveLink:
    return await svc.download(ctx, project_id, item_id)


@router.get("/items/{item_id}/preview", response_model=DriveLink)
async def preview(project_id: uuid.UUID, item_id: ItemId, ctx: ModuleContext = Depends(ctx_dep)) -> DriveLink:
    return await svc.preview(ctx, project_id, item_id)


@router.patch("/items/{item_id}", response_model=DriveItem)
async def rename(project_id: uuid.UUID, item_id: ItemId, body: DriveRename,
                 ctx: ModuleContext = Depends(ctx_dep)) -> DriveItem:
    return await svc.rename(ctx, project_id, item_id, body)


@router.delete("/items/{item_id}", status_code=204)
async def delete(project_id: uuid.UUID, item_id: ItemId, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await svc.delete(ctx, project_id, item_id)
    return Response(status_code=204)
