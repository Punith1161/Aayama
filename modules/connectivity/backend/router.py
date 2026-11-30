from __future__ import annotations

from fastapi import APIRouter, Depends, Response

from aayama_api.sdk import ModuleContext, module_context

from . import service
from .schemas import AuthorizeOut, CallbackIn, CallbackOut, CredentialsIn, ProviderOut, TestOut

router = APIRouter()
ctx_dep = module_context("connectivity")


@router.get("/connectivity/providers", response_model=list[ProviderOut])
async def providers(ctx: ModuleContext = Depends(ctx_dep)) -> list[ProviderOut]:
    return await service.list_providers(ctx)


@router.post("/connectivity/oauth/callback", response_model=CallbackOut)
async def oauth_callback(body: CallbackIn, ctx: ModuleContext = Depends(ctx_dep)) -> CallbackOut:
    return await service.callback(ctx, body)


@router.post("/connectivity/{provider}/authorize", response_model=AuthorizeOut)
async def authorize(provider: str, ctx: ModuleContext = Depends(ctx_dep)) -> AuthorizeOut:
    return await service.authorize(ctx, provider)


@router.post("/connectivity/{provider}/credentials", response_model=ProviderOut)
async def credentials(provider: str, body: CredentialsIn, ctx: ModuleContext = Depends(ctx_dep)) -> ProviderOut:
    return await service.save_credentials(ctx, provider, body)


@router.post("/connectivity/{provider}/test", response_model=TestOut)
async def test_connection(provider: str, ctx: ModuleContext = Depends(ctx_dep)) -> TestOut:
    return await service.test(ctx, provider)


@router.delete("/connectivity/{provider}", status_code=204)
async def disconnect(provider: str, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.disconnect(ctx, provider)
    return Response(status_code=204)
