"""Table-driven capability policy. The ONLY place roles are mapped to capabilities.

Three scopes are evaluated in order (§6):
  1. organisation role  (owner > admin > member > guest)
  2. workspace role     (manager > editor > viewer) — derived from org role unless overridden
  3. project role       (owner > lead > contributor > viewer)

`decide()` is a pure function so the permission-matrix test can enumerate every
role combination × capability without a database.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

Scope = Literal["org", "workspace", "project", "entity"]

ORG_ROLES = ("owner", "admin", "member", "guest")
WORKSPACE_ROLES = ("manager", "editor", "viewer")
PROJECT_ROLES = ("owner", "lead", "contributor", "viewer")

_WS_RANK = {"viewer": 1, "editor": 2, "manager": 3}
_PROJ_RANK = {"viewer": 1, "contributor": 2, "lead": 3, "owner": 4}


def ws_rank(role: str | None) -> int:
    return _WS_RANK.get(role or "", 0)


def proj_rank(role: str | None) -> int:
    return _PROJ_RANK.get(role or "", 0)


@dataclass(frozen=True)
class Capability:
    key: str
    scope: Scope
    org_roles: frozenset[str] = frozenset()        # scope=org
    min_workspace_role: str | None = None          # scope=workspace|entity (workspace-level rows)
    min_project_role: str | None = None            # scope=project|entity (project rows)
    manager_override: bool = False                 # workspace managers may act on any project
    mutates: bool = True                           # denied in archived workspaces


@dataclass(frozen=True)
class RoleSet:
    org_role: str | None = None
    workspace_role: str | None = None
    project_role: str | None = None
    in_project: bool = False                       # resource belongs to a project
    workspace_archived: bool = False


def _org(key: str, *roles: str, mutates: bool = True) -> Capability:
    return Capability(key=key, scope="org", org_roles=frozenset(roles), mutates=mutates)


def _ws(key: str, min_role: str, mutates: bool = True) -> Capability:
    return Capability(key=key, scope="workspace", min_workspace_role=min_role, mutates=mutates)


def _proj(key: str, min_role: str, override: bool = True, mutates: bool = True) -> Capability:
    return Capability(key=key, scope="project", min_project_role=min_role, manager_override=override, mutates=mutates)


CORE_CAPABILITIES: dict[str, Capability] = {c.key: c for c in [
    # organisation
    _org("org.read", "owner", "admin", "member", "guest", mutates=False),
    _org("org.update", "owner", "admin"),
    _org("org.delete", "owner"),
    _org("org.transfer", "owner"),
    _org("org.members.read", "owner", "admin", "member", mutates=False),
    _org("org.members.manage", "owner", "admin"),
    _org("org.codes.manage", "owner", "admin"),
    _org("org.workspaces.create", "owner", "admin"),
    _org("org.audit.read", "owner", "admin", mutates=False),
    # workspace
    _ws("workspace.read", "viewer", mutates=False),
    _ws("workspace.update", "manager"),
    _ws("workspace.archive", "manager"),
    _ws("workspace.delete", "manager"),
    _ws("workspace.modules.manage", "manager"),
    _ws("workspace.modules.request", "editor"),
    _ws("workspace.members.read", "viewer", mutates=False),
    _ws("workspace.members.manage", "manager"),
    _ws("workspace.audit.read", "manager", mutates=False),
    _ws("project.create", "editor"),
    _ws("link.create", "editor"),
    _ws("link.delete", "editor"),
    # project
    _proj("project.read", "viewer", mutates=False),
    _proj("project.update", "owner"),
    _proj("project.members.manage", "owner"),
    _proj("project.transfer", "owner"),
    _proj("project.delete", "owner"),
]}


def module_capability(key: str, min_workspace_role: str | None = None, min_project_role: str | None = None) -> Capability:
    """Default mapping for a module permission declared in module.yaml.

    `x.read` → viewer/viewer; `x.delete` → editor/lead; anything else → editor/contributor.
    A manifest may override either role explicitly.
    """
    action = key.rsplit(".", 1)[-1]
    if action == "read":
        ws_default, proj_default, mutates = "viewer", "viewer", False
    elif action in ("delete", "manage", "approve"):
        ws_default, proj_default, mutates = "editor", "lead", True
    else:
        ws_default, proj_default, mutates = "editor", "contributor", True
    return Capability(
        key=key, scope="entity",
        min_workspace_role=min_workspace_role or ws_default,
        min_project_role=min_project_role or proj_default,
        manager_override=True, mutates=mutates,
    )


def decide(cap: Capability, roles: RoleSet) -> bool:
    """Pure decision: may someone holding `roles` exercise `cap`?"""
    if cap.mutates and roles.workspace_archived and cap.scope != "org":
        return False
    if cap.scope == "org":
        return roles.org_role in cap.org_roles
    if cap.scope == "workspace":
        return ws_rank(roles.workspace_role) >= ws_rank(cap.min_workspace_role)
    # project / entity
    if cap.scope == "project" or roles.in_project:
        if cap.manager_override and roles.workspace_role == "manager":
            return True
        return proj_rank(roles.project_role) >= proj_rank(cap.min_project_role)
    # entity outside any project → workspace role decides
    return ws_rank(roles.workspace_role) >= ws_rank(cap.min_workspace_role)


class PolicyTable:
    """Core capabilities plus everything modules declare at startup."""

    def __init__(self) -> None:
        self._caps: dict[str, Capability] = dict(CORE_CAPABILITIES)

    def register(self, cap: Capability) -> None:
        existing = self._caps.get(cap.key)
        if existing and existing != cap:
            raise ValueError(f"capability {cap.key} registered twice with different rules")
        self._caps[cap.key] = cap

    def get(self, key: str) -> Capability:
        try:
            return self._caps[key]
        except KeyError as exc:
            raise KeyError(f"unknown capability {key!r}; declare it in a module manifest") from exc

    def all(self) -> list[Capability]:
        return sorted(self._caps.values(), key=lambda c: c.key)


POLICIES = PolicyTable()
