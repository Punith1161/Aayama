from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RuleCreate(Strict):
    name: str = Field(min_length=1, max_length=200)
    enabled: bool = True
    trigger_type: str = Field(min_length=3, max_length=200)
    condition: dict[str, Any] = Field(default_factory=dict)
    action_key: str = Field(min_length=1, max_length=200)
    action_params: dict[str, Any] = Field(default_factory=dict)


class RulePatch(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    enabled: bool | None = None
    trigger_type: str | None = Field(default=None, min_length=3, max_length=200)
    condition: dict[str, Any] | None = None
    action_key: str | None = Field(default=None, min_length=1, max_length=200)
    action_params: dict[str, Any] | None = None


class Rule(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    enabled: bool
    trigger_type: str
    condition: dict[str, Any]
    action_key: str
    action_params: dict[str, Any]
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime
    last_run_status: str | None = None
    last_run_at: datetime | None = None
    last_run_error: str | None = None


class TestBody(Strict):
    payload: dict[str, Any] = Field(default_factory=dict)
    actor_id: uuid.UUID | None = None


class DryRunBody(Strict):
    rule: RuleCreate
    payload: dict[str, Any] = Field(default_factory=dict)
    actor_id: uuid.UUID | None = None


class TestResult(BaseModel):
    matched: bool
    would_run: bool
    reason: str | None = None
    action_key: str
    params: dict[str, Any]


class Run(BaseModel):
    id: uuid.UUID
    rule_id: uuid.UUID
    rule_name: str
    event_id: uuid.UUID
    event_type: str
    status: Literal["success", "failed", "skipped"]
    result: dict[str, Any]
    error: str | None
    ran_at: datetime


class RunPage(BaseModel):
    items: list[Run]
    next_cursor: str | None = None


class Trigger(BaseModel):
    key: str
    module: str
    module_name: str


class CatalogueAction(BaseModel):
    key: str
    title: str
    module: str
    module_name: str
    enabled: bool
    params_schema: dict[str, dict[str, Any]]


class Catalogue(BaseModel):
    triggers: list[Trigger]
    actions: list[CatalogueAction]
