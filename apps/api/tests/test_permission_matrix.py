"""Permission matrix: every role combination × every capability, generated from the policy table."""

import itertools

import pytest

from aayama_api.core.permissions.policies import (
    CORE_CAPABILITIES,
    ORG_ROLES,
    PROJECT_ROLES,
    WORKSPACE_ROLES,
    RoleSet,
    decide,
    module_capability,
    proj_rank,
    ws_rank,
)

ALL_CAPS = list(CORE_CAPABILITIES.values()) + [
    module_capability("task.read"), module_capability("task.create"), module_capability("task.delete"),
    module_capability("invoice.send", min_workspace_role="manager", min_project_role="lead"),
]


def expected(cap, rs: RoleSet) -> bool:
    """Independent restatement of the permission rules, used as the oracle."""
    if cap.mutates and rs.workspace_archived and cap.scope != "org":
        return False
    if cap.scope == "org":
        return rs.org_role in cap.org_roles
    if cap.scope == "workspace" or (cap.scope == "entity" and not rs.in_project):
        return ws_rank(rs.workspace_role) >= ws_rank(cap.min_workspace_role)
    if rs.workspace_role == "manager" and cap.manager_override:
        return True
    return proj_rank(rs.project_role) >= proj_rank(cap.min_project_role)


ROLESETS = [
    RoleSet(org_role=o, workspace_role=w, project_role=p, in_project=ip, workspace_archived=a)
    for o, w, p, ip, a in itertools.product(
        (*ORG_ROLES, None), (*WORKSPACE_ROLES, None), (*PROJECT_ROLES, None), (False, True), (False, True))
]


@pytest.mark.parametrize("cap", ALL_CAPS, ids=lambda c: c.key)
def test_matrix(cap):
    for rs in ROLESETS:
        assert decide(cap, rs) == expected(cap, rs), (cap.key, rs)


def test_key_rules():
    member_editor = RoleSet(org_role="member", workspace_role="editor")
    assert not decide(CORE_CAPABILITIES["workspace.modules.manage"], member_editor)
    assert decide(CORE_CAPABILITIES["workspace.modules.request"], member_editor)
    assert decide(CORE_CAPABILITIES["org.codes.manage"], RoleSet(org_role="admin"))
    assert not decide(CORE_CAPABILITIES["org.delete"], RoleSet(org_role="admin"))
    # guest with a contributor project role can create tasks in that project only
    guest = RoleSet(org_role="guest", project_role="contributor", in_project=True)
    assert decide(module_capability("task.create"), guest)
    assert not decide(module_capability("task.create"), RoleSet(org_role="guest", in_project=False))
    # project viewer cannot edit, owner can transfer
    assert not decide(CORE_CAPABILITIES["project.update"], RoleSet(project_role="lead", in_project=True))
    assert decide(CORE_CAPABILITIES["project.transfer"], RoleSet(project_role="owner", in_project=True))
    # archived workspace is read only
    assert not decide(module_capability("task.create"), RoleSet(workspace_role="manager", workspace_archived=True))
    assert decide(module_capability("task.read"), RoleSet(workspace_role="viewer", workspace_archived=True))
