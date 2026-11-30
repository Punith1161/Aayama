from __future__ import annotations

from fastapi import APIRouter, Depends, Response

from aayama_api.sdk import ModuleContext, module_context

from . import service
from .schemas import (
    AppCredentialsIn,
    AuthorizeIn,
    AuthorizeOut,
    CallbackIn,
    CallbackOut,
    CredentialsIn,
    ProviderOut,
    TestOut,
)

router = APIRouter()
ctx_dep = module_context("connectivity")


@router.get("/connectivity/providers", response_model=list[ProviderOut])
async def providers(ctx: ModuleContext = Depends(ctx_dep)) -> list[ProviderOut]:
    return await service.list_providers(ctx)


@router.post("/connectivity/oauth/callback", response_model=CallbackOut)
async def oauth_callback(body: CallbackIn, ctx: ModuleContext = Depends(ctx_dep)) -> CallbackOut:
    return await service.callback(ctx, body)


@router.post("/connectivity/{provider}/authorize", response_model=AuthorizeOut)
async def authorize(provider: str, body: AuthorizeIn | None = None,
                    ctx: ModuleContext = Depends(ctx_dep)) -> AuthorizeOut:
    """Optional body `{redirect_uri}`: the web app's own `<origin>/connect/callback`; only origins in
    APP_BASE_URL / CORS_ORIGINS are accepted. Default: APP_BASE_URL."""
    return await service.authorize(ctx, provider, body)


@router.put("/connectivity/{provider}/app-credentials", response_model=ProviderOut)
async def save_app_credentials(provider: str, body: AppCredentialsIn,
                               ctx: ModuleContext = Depends(ctx_dep)) -> ProviderOut:
    """Managers: the provider's OAuth app registration for this workspace. Secrets are write-only."""
    return await service.save_app_credentials(ctx, provider, body)


@router.delete("/connectivity/{provider}/app-credentials", status_code=204)
async def delete_app_credentials(provider: str, ctx: ModuleContext = Depends(ctx_dep)) -> Response:
    await service.delete_app_credentials(ctx, provider)
    return Response(status_code=204)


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
