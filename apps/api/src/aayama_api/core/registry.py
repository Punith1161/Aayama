"""ModuleRegistry: discovers manifests, validates the dependency graph, loads backends,
registers capabilities, event subscriptions, routers and ports."""

from __future__ import annotations

import importlib
import logging
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from sqlalchemy.ext.asyncio import AsyncConnection

from aayama_api.core.auth import Actor, current_actor
from aayama_api.core.db import fetch_one, fetch_val, get_conn
from aayama_api.core.errors import ModuleDisabled, NotFound
from aayama_api.core.events import EventBus
from aayama_api.core.manifest import ActionSpec, ModuleManifest, load_manifest
from aayama_api.core.module_api import ActionHandler, BackendModule, ModuleContext, Workspace
from aayama_api.core.permissions.authorizer import Authorizer, get_authorizer
from aayama_api.core.permissions.policies import POLICIES, PolicyTable, module_capability

log = logging.getLogger("aayama.registry")


class ManifestError(ValueError):
    pass


@dataclass
class LoadedModule:
    manifest: ModuleManifest
    backend: BackendModule
    path: Path


class ModuleRegistry:
    def __init__(self, policies: PolicyTable = POLICIES) -> None:
        self.modules: dict[str, LoadedModule] = {}
        self.order: list[str] = []
        self.bus = EventBus()
        self.policies = policies

    # ------------------------------------------------------------------ discovery
    def discover(self, modules_path: Path) -> None:
        root = str(modules_path.parent)
        if root not in sys.path:
            sys.path.insert(0, root)
        manifests: dict[str, tuple[ModuleManifest, Path]] = {}
        for yml in sorted(modules_path.glob("*/module.yaml")):
            m = load_manifest(yml)
            manifests[m.key] = (m, yml.parent)
        self._validate({k: v[0] for k, v in manifests.items()})
        for key in self.order:
            m, path = manifests[key]
            backend = BackendModule()
            if (path / "backend" / "__init__.py").exists():
                mod = importlib.import_module(f"{modules_path.name}.{key}.backend")
                backend = getattr(mod, "module", None) or BackendModule()
                if not isinstance(backend, BackendModule):
                    raise ManifestError(f"{key}: backend `module` must be a BackendModule")
            self.modules[key] = LoadedModule(manifest=m, backend=backend, path=path)
            self._register(m, backend)
        log.info("modules loaded", extra={"modules": self.order})

    def _validate(self, manifests: dict[str, ModuleManifest]) -> None:
        nav_paths: dict[str, str] = {}
        widget_ids: set[str] = set()
        for m in manifests.values():
            for dep in m.requires + m.optional_with:
                if dep not in manifests and dep in m.requires:
                    raise ManifestError(f"{m.key} requires unknown module {dep!r}")
            for n in m.nav:
                seg = n.path.split("/")[0]
                if seg in nav_paths and nav_paths[seg] != m.key:
                    raise ManifestError(f"nav path {seg!r} used by both {nav_paths[seg]} and {m.key}")
                nav_paths[seg] = m.key
            for w in m.widgets:
                if not w.id.startswith(m.key + "."):
                    raise ManifestError(f"widget {w.id} must be prefixed with '{m.key}.'")
                if w.id in widget_ids:
                    raise ManifestError(f"duplicate widget id {w.id}")
                widget_ids.add(w.id)
        # topological sort; reject cycles
        order: list[str] = []
        state: dict[str, int] = {}

        def visit(k: str, stack: list[str]) -> None:
            if state.get(k) == 2:
                return
            if state.get(k) == 1:
                raise ManifestError("dependency cycle: " + " -> ".join([*stack, k]))
            state[k] = 1
            for d in manifests[k].requires:
                visit(d, [*stack, k])
            state[k] = 2
            order.append(k)

        for k in sorted(manifests):
            visit(k, [])
        self.order = order

    def _register(self, m: ModuleManifest, b: BackendModule) -> None:
        for p in m.permissions:
            self.policies.register(module_capability(p.key, p.min_workspace_role, p.min_project_role))
        declared = set(m.events_consumed)
        for event_key, handler in b.event_handlers.items():
            if event_key not in declared:
                raise ManifestError(f"{m.key} handles {event_key} but does not list it in events_consumed")
            self.bus.subscribe(m.key, event_key, handler)
        declared_actions = {a.key for a in m.actions_provided}
        for a in b.actions:
            if a not in declared_actions:
                raise ManifestError(f"{m.key} registers action {a!r} without declaring it in actions_provided")
        for t in b.linkables:
            if t not in m.linkable_types:
                raise ManifestError(f"{m.key} resolves linkable {t!r} without declaring linkable:{t}")

    # ------------------------------------------------------------------ queries
    def get(self, key: str) -> LoadedModule:
        try:
            return self.modules[key]
        except KeyError as exc:
            raise NotFound(f"Unknown module {key!r}") from exc

    def get_port(self, key: str) -> object | None:
        lm = self.modules.get(key)
        return lm.backend.port if lm else None

    def manifests(self) -> list[ModuleManifest]:
        return [self.modules[k].manifest for k in self.order]

    def dependents_of(self, key: str) -> list[str]:
        """Modules that (transitively) require `key`."""
        out: list[str] = []
        frontier = [key]
        while frontier:
            cur = frontier.pop()
            for k, lm in self.modules.items():
                if cur in lm.manifest.requires and k not in out:
                    out.append(k)
                    frontier.append(k)
        return out

    def requirements_of(self, key: str) -> list[str]:
        out: list[str] = []
        frontier = list(self.get(key).manifest.requires)
        while frontier:
            cur = frontier.pop()
            if cur not in out:
                out.append(cur)
                frontier.extend(self.get(cur).manifest.requires)
        return out

    def actions(self) -> dict[str, tuple[str, ActionSpec, ActionHandler]]:
        """Automation actions from every module: key -> (module_key, spec, handler)."""
        out: dict[str, tuple[str, ActionSpec, ActionHandler]] = {}
        for key in self.order:
            lm = self.modules[key]
            specs = {a.key: a for a in lm.manifest.actions_provided}
            for action_key, handler in lm.backend.actions.items():
                out[action_key] = (key, specs.get(action_key) or ActionSpec(key=action_key, title=action_key), handler)
        return out

    def linkable_owner(self, entity_type: str) -> LoadedModule | None:
        for lm in self.modules.values():
            if entity_type in lm.backend.linkables:
                return lm
        return None

    async def is_enabled(self, conn: AsyncConnection, workspace_id: uuid.UUID | None, key: str) -> bool:
        if workspace_id is None or key not in self.modules:
            return key in self.modules
        return bool(await fetch_val(
            conn, "select enabled from core.workspace_modules where workspace_id = :w and module_key = :k",
            w=workspace_id, k=key,
        ))

    # ------------------------------------------------------------------ wiring
    def mount(self, app: FastAPI) -> None:
        for key in self.order:
            router = self.modules[key].backend.router
            if router is not None:
                app.include_router(router, prefix="/api/v1/workspaces/{workspace_id}",
                                   tags=[f"module:{key}"], dependencies=[Depends(module_guard(self, key))])


_REGISTRY: ModuleRegistry | None = None


def get_registry() -> ModuleRegistry:
    if _REGISTRY is None:
        raise RuntimeError("module registry not initialised")
    return _REGISTRY


def set_registry(reg: ModuleRegistry | None) -> None:
    global _REGISTRY
    _REGISTRY = reg


async def load_workspace(conn: AsyncConnection, workspace_id: uuid.UUID) -> Workspace:
    row = await fetch_one(
        conn,
        """select w.*, coalesce(w.currency, u.currency) as eff_currency, coalesce(w.timezone, u.timezone) as eff_tz
           from core.workspaces w join core.users u on u.id = w.owner_id
           where w.id = :w and w.deleted_at is null""",
        w=workspace_id,
    )
    if row is None:
        raise NotFound("Workspace not found")
    return Workspace(id=row["id"], slug=row["slug"], name=row["name"], type=row["type"], org_id=row["org_id"],
                     owner_id=row["owner_id"], currency=row["eff_currency"].strip(), timezone=row["eff_tz"],
                     archived=row["archived_at"] is not None)


def module_guard(registry: ModuleRegistry, key: str):  # type: ignore[no-untyped-def]
    async def _guard(request: Request, conn: AsyncConnection = Depends(get_conn),
                     actor: Actor = Depends(current_actor)) -> None:
        try:
            ws_id = uuid.UUID(str(request.path_params["workspace_id"]))
        except (KeyError, ValueError) as exc:
            raise NotFound() from exc
        has_access = await fetch_val(
            conn,
            """select core.is_workspace_member(:w, :u)
                  or exists (select 1 from core.projects p where p.workspace_id = :w
                             and core.has_project_role(p.id, 'viewer', :u))""",
            w=ws_id, u=actor.id,
        )
        if not has_access:
            raise NotFound("Workspace not found")
        if not await registry.is_enabled(conn, ws_id, key):
            raise ModuleDisabled(f"Module {key} is not enabled in this workspace")

    return _guard


def module_context(key: str):  # type: ignore[no-untyped-def]
    """Route dependency giving a module its ModuleContext (guard already ran)."""

    async def _ctx(request: Request, conn: AsyncConnection = Depends(get_conn),
                   actor: Actor = Depends(current_actor),
                   authz: Authorizer = Depends(get_authorizer)) -> ModuleContext:
        ws = await load_workspace(conn, uuid.UUID(str(request.path_params["workspace_id"])))
        return ModuleContext(module_key=key, conn=conn, actor=actor, workspace=ws, authz=authz,
                             registry=get_registry(), trace_id=getattr(request.state, "request_id", None))

    return _ctx
