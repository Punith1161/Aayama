"""Module manifest validation and the dependency graph."""

from pathlib import Path

import pytest

from aayama_api.core.permissions.policies import PolicyTable
from aayama_api.core.registry import ManifestError, ModuleRegistry


def write(root: Path, key: str, extra: str = "") -> None:
    (root / key).mkdir(parents=True)
    (root / key / "module.yaml").write_text(
        f"key: {key}\nversion: 1.0.0\nname: {key.title()}\ncategory: work\ndescription: test\n{extra}")


def load(root: Path) -> ModuleRegistry:
    reg = ModuleRegistry(PolicyTable())
    reg.discover(root)
    return reg


def test_topological_order_and_dependents(tmp_path):
    root = tmp_path / "mods_a"
    write(root, "clients")
    write(root, "invoices", "requires: [clients]\n")
    write(root, "reminders", "requires: [invoices]\n")
    reg = load(root)
    assert reg.order.index("clients") < reg.order.index("invoices") < reg.order.index("reminders")
    assert set(reg.dependents_of("clients")) == {"invoices", "reminders"}
    assert reg.requirements_of("reminders") == ["invoices", "clients"]


def test_cycle_rejected(tmp_path):
    root = tmp_path / "mods_b"
    write(root, "a", "requires: [b]\n")
    write(root, "b", "requires: [a]\n")
    with pytest.raises(ManifestError, match="cycle"):
        load(root)


def test_unknown_requirement_rejected(tmp_path):
    root = tmp_path / "mods_c"
    write(root, "a", "requires: [ghost]\n")
    with pytest.raises(ManifestError, match="unknown"):
        load(root)


def test_widget_prefix_and_nav_conflicts(tmp_path):
    root = tmp_path / "mods_d"
    write(root, "a", "widgets:\n  - {id: wrong.id, title: X}\n")
    with pytest.raises(ManifestError, match="prefixed"):
        load(root)
    root2 = tmp_path / "mods_e"
    write(root2, "a", "nav:\n  - {label: A, path: same}\n")
    write(root2, "b", "nav:\n  - {label: B, path: same}\n")
    with pytest.raises(ManifestError, match="nav path"):
        load(root2)


def test_bad_event_name_rejected(tmp_path):
    root = tmp_path / "mods_f"
    write(root, "a", "events_emitted: [NotAnEvent]\n")
    with pytest.raises(Exception, match="thing.happened@1"):
        load(root)


def test_real_modules_load():
    from aayama_api.settings import get_settings
    reg = load(get_settings().modules_path)
    assert "projects" in reg.order
