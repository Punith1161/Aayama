from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response

from aayama_api.sdk import ModuleContext, check_if_match, idempotent, module_context, set_etag

from . import service
from .schemas import (
    ClientOption,
    InvoiceCreate,
    InvoiceDetail,
    InvoicePage,
    InvoicePatch,
    MarkPaid,
    Status,
    Summary,
)

router = APIRouter()
ctx_dep = module_context("invoices")


@router.get("/invoices", response_model=InvoicePage)
async def list_invoices(status: list[Status] | None = Query(None), client_id: uuid.UUID | None = None,
                        project_id: uuid.UUID | None = None, limit: int | None = Query(None, ge=1, le=200),
                        cursor: str | None = None, ctx: ModuleContext = Depends(ctx_dep)) -> InvoicePage:
    await ctx.ensure("invoice.read", project_id=project_id)
    return await service.list_invoices(ctx, statuses=list(status) if status else None, client_id=client_id,
                                       project_id=project_id, limit=limit, cursor=cursor)


@router.get("/invoices/summary", response_model=Summary)
async def invoice_summary(attention_limit: int = Query(10, ge=1, le=50),
                          ctx: ModuleContext = Depends(ctx_dep)) -> Summary:
    await ctx.ensure("invoice.read")
    return await service.summary(ctx, attention_limit)


@router.get("/invoices/client-options", response_model=list[ClientOption])
async def client_options(q: str | None = Query(None, max_length=200),
                         ctx: ModuleContext = Depends(ctx_dep)) -> list[ClientOption]:
    await ctx.ensure("invoice.create")
    return await service.client_options(ctx, q)


@router.post("/invoices", status_code=201, response_model=InvoiceDetail)
async def create_invoice(body: InvoiceCreate, request: Request, ctx: ModuleContext = Depends(ctx_dep)) -> object:
    await ctx.ensure("invoice.create", project_id=body.project_id)
    return await idempotent(ctx.conn, request, ctx.actor.id, body, lambda: service.create(ctx, body))


@router.get("/invoices/{ref}", response_model=InvoiceDetail)
async def get_invoice(ref: str, response: Response, ctx: ModuleContext = Depends(ctx_dep)) -> InvoiceDetail:
    """`ref` is the invoice number (INV-2026-0001) or its id."""
    await ctx.ensure("invoice.read", project_id=await service.project_of(ctx, ref))
    out = await service.get(ctx, ref)
    set_etag(response, service.etag(out))
    return out


@router.patch("/invoices/{ref}", response_model=InvoiceDetail)
async def patch_invoice(ref: str, body: InvoicePatch, request: Request, response: Response,
                        ctx: ModuleContext = Depends(ctx_dep)) -> InvoiceDetail:
    await ctx.ensure("invoice.update", project_id=await service.project_of(ctx, ref))
    out = await service.update(ctx, ref, body, lambda current: check_if_match(request, current))
    set_etag(response, service.etag(out))
    return out


@router.delete("/invoices/{ref}", status_code=204)
async def delete_invoice(ref: str, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await ctx.ensure("invoice.delete", project_id=await service.project_of(ctx, ref))
    await service.delete(ctx, ref)
    return Response(status_code=204)


@router.post("/invoices/{ref}/send", response_model=InvoiceDetail)
async def send_invoice(ref: str, ctx: ModuleContext = Depends(ctx_dep)) -> InvoiceDetail:
    await ctx.ensure("invoice.send", project_id=await service.project_of(ctx, ref))
    return await service.send(ctx, ref)


@router.post("/invoices/{ref}/mark-paid", response_model=InvoiceDetail)
async def mark_paid(ref: str, body: MarkPaid | None = None, ctx: ModuleContext = Depends(ctx_dep)) -> InvoiceDetail:
    await ctx.ensure("invoice.mark_paid", project_id=await service.project_of(ctx, ref))
    return await service.mark_paid(ctx, ref, body or MarkPaid())


@router.post("/invoices/{ref}/void", response_model=InvoiceDetail)
async def void_invoice(ref: str, ctx: ModuleContext = Depends(ctx_dep)) -> InvoiceDetail:
    await ctx.ensure("invoice.update", project_id=await service.project_of(ctx, ref))
    return await service.void(ctx, ref)
