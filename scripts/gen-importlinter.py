#!/usr/bin/env python3
"""Generate apps/api/.importlinter from the modules folder (§8.3 rules 1 + kernel surface).

Contracts:
  1. modules-independent: modules.<a> never imports modules.<b> internals. The ONLY allowed
     cross-module import is the other module's public index `modules.<b>.backend` (enforced by
     listing every non-index subpackage as forbidden).
  2. modules-use-sdk-only: modules import the kernel only via `aayama_api.sdk`.
  3. core-does-not-import-modules: the kernel never depends on a module.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
mods = sorted(p.parent.name for p in (ROOT / "modules").glob("*/module.yaml") if (p.parent / "backend").is_dir())

lines = ["[importlinter]", "root_packages =", "    aayama_api", "    modules", "", ""]
lines += ["[importlinter:contract:core-does-not-import-modules]", "name = Kernel never imports modules",
          "type = forbidden", "source_modules =", "    aayama_api", "forbidden_modules =", "    modules", "", ""]
if mods:
    lines += ["[importlinter:contract:modules-use-sdk-only]", "name = Modules use only aayama_api.sdk",
              "type = forbidden", "source_modules ="]
    lines += [f"    modules.{m}" for m in mods]
    lines += ["forbidden_modules =", "    aayama_api.core", "    aayama_api.main", "    aayama_api.settings",
              "ignore_imports =", "    aayama_api.sdk -> aayama_api.core.**", "    modules.*.tests.** -> aayama_api.**",
              "", ""]
    for m in mods:
        others = [o for o in mods if o != m]
        if not others:
            continue
        internals = []
        for o in others:
            for sub in sorted((ROOT / "modules" / o / "backend").glob("*.py")):
                if sub.stem != "__init__":
                    internals.append(f"modules.{o}.backend.{sub.stem}")
        if not internals:
            continue
        lines += [f"[importlinter:contract:{m}-no-internals]", f"name = {m} imports other modules only via their index",
                  "type = forbidden", "source_modules =", f"    modules.{m}", "forbidden_modules ="]
        lines += [f"    {i}" for i in internals]
        lines += ["allow_indirect_imports = True", "", ""]
(ROOT / "apps" / "api" / ".importlinter").write_text("\n".join(lines))
print(f"wrote .importlinter for {len(mods)} module backends")
