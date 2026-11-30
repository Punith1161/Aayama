"""module.yaml schema. The manifest is the only public contract the platform reads."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, Field, field_validator, model_validator

Category = Literal["work", "money", "life", "collaboration", "system"]
WorkspaceType = Literal["personal", "organisation"]
Template = Literal["personal", "office", "freelance", "other"]

_KEY = re.compile(r"^[a-z][a-z0-9_]*$")
_EVENT = re.compile(r"^(\*|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+@\d+)$")
_SEMVER = re.compile(r"^\d+\.\d+\.\d+$")


class NavItem(BaseModel):
    label: str
    path: str                       # relative to /w/{ws}/ ; first segment must be unique platform-wide
    icon: str = "circle"
    order: int = 100


class WidgetSpec(BaseModel):
    id: str
    title: str
    description: str = ""
    default_size: tuple[int, int] = (4, 4)
    min_size: tuple[int, int] = (2, 2)
    max_size: tuple[int, int] = (12, 12)
    capabilities_required: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _sizes(self) -> WidgetSpec:
        (dw, dh), (mw, mh), (xw, xh) = self.default_size, self.min_size, self.max_size
        if not (mw <= dw <= xw and mh <= dh <= xh):
            raise ValueError(f"widget {self.id}: default_size must lie between min_size and max_size")
        return self


class PermissionSpec(BaseModel):
    key: str
    min_workspace_role: Literal["viewer", "editor", "manager"] | None = None
    min_project_role: Literal["viewer", "contributor", "lead", "owner"] | None = None


class ActionSpec(BaseModel):
    key: str                        # e.g. tasks.create_task
    title: str
    params_schema: dict[str, object] = Field(default_factory=dict)


class ModuleManifest(BaseModel):
    key: str
    version: str
    name: str
    category: Category
    description: str
    icon: str = "box"
    system: bool = False            # enabled by default, hidden from the picker
    requires: list[str] = Field(default_factory=list)
    optional_with: list[str] = Field(default_factory=list)
    scopes: list[Literal["workspace", "project"]] = Field(default_factory=lambda: ["workspace"])  # type: ignore[arg-type]
    workspace_types: list[WorkspaceType] = Field(default_factory=lambda: ["personal", "organisation"])  # type: ignore[arg-type]
    recommended_for: list[Template] = Field(default_factory=list)
    capabilities_provided: list[str] = Field(default_factory=list)
    events_emitted: list[str] = Field(default_factory=list)
    events_consumed: list[str] = Field(default_factory=list)
    nav: list[NavItem] = Field(default_factory=list)
    widgets: list[WidgetSpec] = Field(default_factory=list)
    settings_schema: str | None = None
    permissions: list[PermissionSpec] = Field(default_factory=list)
    actions_provided: list[ActionSpec] = Field(default_factory=list)
    database_schema: str | None = None
    phase: int = 0

    @field_validator("key")
    @classmethod
    def _key(cls, v: str) -> str:
        if not _KEY.match(v):
            raise ValueError("module key must be snake_case")
        return v

    @field_validator("version")
    @classmethod
    def _version(cls, v: str) -> str:
        if not _SEMVER.match(v):
            raise ValueError("version must be semver x.y.z")
        return v

    @field_validator("events_emitted", "events_consumed")
    @classmethod
    def _events(cls, v: list[str]) -> list[str]:
        for e in v:
            if not _EVENT.match(e):
                raise ValueError(f"event {e!r} must look like 'thing.happened@1'")
        return v

    @field_validator("permissions", mode="before")
    @classmethod
    def _perm_strings(cls, v: object) -> object:
        if isinstance(v, list):
            return [{"key": p} if isinstance(p, str) else p for p in v]
        return v

    @property
    def linkable_types(self) -> list[str]:
        return [c.split(":", 1)[1] for c in self.capabilities_provided if c.startswith("linkable:")]

    def allowed_in(self, workspace_type: str) -> bool:
        return workspace_type in self.workspace_types


def load_manifest(path: Path) -> ModuleManifest:
    with path.open() as fh:
        data = yaml.safe_load(fh)
    m = ModuleManifest.model_validate(data)
    if m.key != path.parent.name:
        raise ValueError(f"{path}: key {m.key!r} must match folder name {path.parent.name!r}")
    return m
