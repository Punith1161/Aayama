from __future__ import annotations

import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, idempotent, module_context

from . import service
from .schemas import (
    Claim,
    ClaimCreate,
    ClaimPage,
    ClaimUpdate,
    Decision,
    PendingSummary,
    ReceiptLink,
    ReceiptUpload,
    ReceiptUploadRequest,
)

router = APIRouter()
ctx_dep = module_context("reimbursements")
BASE = "/reimbursements/claims"


@router.get("/reimbursements/summary", response_model=PendingSummary)
async def summary(ctx: ModuleContext = Depends(ctx_dep)) -> PendingSummary:
    await ctx.ensure("reimbursement.read")
    return await service.pending(ctx)


@router.get(BASE, response_model=ClaimPage)
async def list_claims(
    scope: Literal["mine", "approvals", "payable", "all"] = "mine",
    status: Literal["draft", "submitted", "approved", "rejected", "paid"] | None = None,
    limit: int | None = Query(None, ge=1, le=100), cursor: str | None = None,
    ctx: ModuleContext = Depends(ctx_dep),
) -> ClaimPage:
    await ctx.ensure("reimbursement.read")
    return await service.list_claims(ctx, scope=scope, status=status, limit=limit, cursor=cursor)


@router.post(BASE, status_code=201)
async def create_claim(body: ClaimCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> Any:
    await ctx.ensure("reimbursement.create", project_id=body.project_id)
    return await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create_claim(ctx, body))


@router.get(BASE + "/{claim_id}", response_model=Claim)
async def get_claim(claim_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Claim:
    await ctx.ensure("reimbursement.read")
    return await service.get_claim(ctx, claim_id)


@router.patch(BASE + "/{claim_id}", response_model=Claim)
async def update_claim(claim_id: uuid.UUID, body: ClaimUpdate, ctx: ModuleContext = Depends(ctx_dep)) -> Claim:
    await ctx.ensure("reimbursement.read")
    return await service.update_claim(ctx, claim_id, body)


@router.delete(BASE + "/{claim_id}", status_code=204)
async def delete_claim(claim_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("reimbursement.read")
    await service.delete_claim(ctx, claim_id)
    return Response(status_code=204)


@router.post(BASE + "/{claim_id}/submit", response_model=Claim)
async def submit(claim_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Claim:
    await ctx.ensure("reimbursement.read")
    return await service.submit_claim(ctx, claim_id)


@router.post(BASE + "/{claim_id}/approve", response_model=Claim)
async def approve(claim_id: uuid.UUID, body: Decision | None = None, ctx: ModuleContext = Depends(ctx_dep)) -> Claim:
    await ctx.ensure("reimbursement.read")
    return await service.decide(ctx, claim_id, "approve", body.note if body else "")


@router.post(BASE + "/{claim_id}/reject", response_model=Claim)
async def reject(claim_id: uuid.UUID, body: Decision, ctx: ModuleContext = Depends(ctx_dep)) -> Claim:
    await ctx.ensure("reimbursement.read")
    return await service.decide(ctx, claim_id, "reject", body.note)


@router.post(BASE + "/{claim_id}/pay", response_model=Claim)
async def pay(claim_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> Claim:
    await ctx.ensure("reimbursement.pay")
    return await service.pay(ctx, claim_id)


@router.post(BASE + "/{claim_id}/receipt", response_model=ReceiptUpload)
async def receipt_upload(claim_id: uuid.UUID, body: ReceiptUploadRequest,
                         ctx: ModuleContext = Depends(ctx_dep)) -> ReceiptUpload:
    """Returns a signed upload URL; the client PUTs the file there."""
    await ctx.ensure("reimbursement.read")
    return await service.receipt_upload(ctx, claim_id, body)


@router.get(BASE + "/{claim_id}/receipt", response_model=ReceiptLink)
async def receipt_link(claim_id: uuid.UUID, ctx: ModuleContext = Depends(ctx_dep)) -> ReceiptLink:
    await ctx.ensure("reimbursement.read")
    return await service.receipt_link(ctx, claim_id)
