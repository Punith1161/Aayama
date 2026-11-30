"""Pydantic request bodies for core routes."""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

OrgRole = Literal["admin", "member", "guest"]
WsRole = Literal["manager", "editor", "viewer"]
ProjectRole = Literal["lead", "contributor", "viewer"]
ProjectStatus = Literal["planning", "active", "on_hold", "completed", "archived"]
HexColor = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MePatch(Strict):
    display_name: str | None = Field(default=None, min_length=1, max_length=80)
    avatar_url: str | None = None
    timezone: str | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)


class OrgCreate(Strict):
    name: str = Field(min_length=1, max_length=80)
    logo_url: str | None = None


class OrgPatch(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    slug: str | None = Field(default=None, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$", max_length=64)
    logo_url: str | None = None


class JoinBody(Strict):
    code: str = Field(min_length=6, max_length=32)


class JoinCodeCreate(Strict):
    default_role: OrgRole = "member"
    default_workspace_ids: list[uuid.UUID] = Field(default_factory=list)
    requires_approval: bool = False
    max_uses: int | None = Field(default=None, gt=0)
    expires_in_days: int | None = Field(default=30, gt=0, le=365)


class RoleBody(Strict):
    role: OrgRole


class TransferBody(Strict):
    user_id: uuid.UUID


class DecisionBody(Strict):
    approve: bool


class InviteBody(Strict):
    emails: list[EmailStr] = Field(min_length=1, max_length=50)
    role: OrgRole = "member"
    workspace_ids: list[uuid.UUID] = Field(default_factory=list)


class WorkspaceCreate(Strict):
    name: str = Field(min_length=1, max_length=60)
    org_id: uuid.UUID | None = None
    template: Literal["personal", "office", "freelance", "other"] | None = None
    modules: list[str] | None = None
    slug: str | None = Field(default=None, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$", max_length=64)
    color: str | None = HexColor
    icon: str | None = None
    description: str = Field(default="", max_length=500)
    timezone: str | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)


class WorkspacePatch(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    slug: str | None = Field(default=None, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$", max_length=64)
    color: str | None = HexColor
    icon: str | None = None
    description: str | None = Field(default=None, max_length=500)
    timezone: str | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)


class DeleteConfirm(Strict):
    confirm_name: str


class WorkspaceMemberBody(Strict):
    user_id: uuid.UUID
    role: WsRole | None = None


class ModuleToggle(Strict):
    enabled: bool


class ModulePurge(Strict):
    confirm: str


class ModuleSettings(Strict):
    settings: dict[str, Any]


class ModuleRequest(Strict):
    module_key: str
    enable: bool


class ProjectCreate(Strict):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=5000)
    color: str | None = HexColor
    status: ProjectStatus = "planning"
    start_date: date | None = None
    target_date: date | None = None
    owner_id: uuid.UUID | None = None
    client_id: uuid.UUID | None = None
    budget_minor: int | None = Field(default=None, ge=0)
    budget_currency: str | None = Field(default=None, min_length=3, max_length=3)

    @field_validator("budget_currency")
    @classmethod
    def _upper(cls, v: str | None) -> str | None:
        return v.upper() if v else v


class ProjectPatch(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    slug: str | None = Field(default=None, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$", max_length=80)
    description: str | None = Field(default=None, max_length=5000)
    color: str | None = HexColor
    status: ProjectStatus | None = None
    start_date: date | None = None
    target_date: date | None = None
    client_id: uuid.UUID | None = None
    budget_minor: int | None = Field(default=None, ge=0)
    budget_currency: str | None = Field(default=None, min_length=3, max_length=3)


class ProjectMemberBody(Strict):
    user_id: uuid.UUID
    role: ProjectRole = "contributor"


class OwnerBody(Strict):
    user_id: uuid.UUID
    previous_owner_role: ProjectRole = "lead"


class GridItem(BaseModel):
    i: str
    x: int = Field(ge=0)
    y: int = Field(ge=0)
    w: int = Field(ge=1, le=12)
    h: int = Field(ge=1, le=24)


class LayoutBody(Strict):
    items: list[GridItem] = Field(max_length=100)
    md: list[GridItem] | None = None
    sm_order: list[str] = Field(default_factory=list)
    hidden: list[str] = Field(default_factory=list)


class PresetBody(Strict):
    name: str = Field(min_length=1, max_length=60)
    layout: LayoutBody


class NavBody(Strict):
    order_keys: list[str] = Field(default_factory=list, max_length=100)
    hidden_keys: list[str] = Field(default_factory=list, max_length=100)
    pinned: list[dict[str, Any]] = Field(default_factory=list, max_length=30)
    collapsed: bool = False


class LinkCreate(Strict):
    source_type: str
    source_id: uuid.UUID
    target_type: str
    target_id: uuid.UUID
    relation: Literal["relates_to", "blocks", "derived_from", "attached_to", "scheduled_for"] = "relates_to"


class OnboardingPut(Strict):
    step: int = Field(ge=1, le=8)
    data: dict[str, Any] = Field(default_factory=dict)
