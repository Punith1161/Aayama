"""Pure automation rules: the condition language, params templating and rule validation.

No framework or database imports — everything here is unit-tested in isolation.

Condition language (JSON):

* ``{}`` or ``None``                      → always true
* ``{"all": [c, ...]}``                   → every child is true (empty list → true)
* ``{"any": [c, ...]}``                   → at least one child is true (empty list → false)
* ``{"not": c}``                          → negation
* ``{"field": "payload.priority", "op": "eq", "value": "high"}`` → leaf

Fields are dotted paths into the event envelope: ``type``, ``key``, ``version``, ``actor_id``,
``workspace_id``, ``occurred_at``, ``payload.<...>``. Numeric segments index into lists.

Missing fields: every operator is false for a missing (or null) field except ``ne`` (true) and
``exists`` with ``value: false`` (true).
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

OPS = ("eq", "ne", "in", "contains", "gt", "gte", "lt", "lte", "exists")
MAX_DEPTH = 8          # nesting depth of all/any/not
MAX_LEAVES = 50        # leaves per condition
MAX_AUTOMATION_DEPTH = 3
TRIGGER_RE = re.compile(r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+@\d+$")
FIELD_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$")
PLACEHOLDER_RE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*\}\}")

_MISSING = object()


class RuleError(ValueError):
    """A rule definition is invalid. `path` points at the offending JSON node (e.g. ``condition.all[1].op``)."""

    def __init__(self, path: str, message: str) -> None:
        super().__init__(f"{path}: {message}")
        self.path = path
        self.message = message


# --------------------------------------------------------------------------- envelope / paths
def envelope(*, id: Any, type: str, version: int, occurred_at: Any, workspace_id: Any, actor_id: Any,
             payload: Mapping[str, Any]) -> dict[str, Any]:
    """The JSON-shaped event envelope conditions and templates are evaluated against."""
    return {
        "id": str(id) if id is not None else None,
        "type": type,
        "version": version,
        "key": f"{type}@{version}",
        "occurred_at": occurred_at.isoformat() if hasattr(occurred_at, "isoformat") else occurred_at,
        "workspace_id": str(workspace_id) if workspace_id is not None else None,
        "actor_id": str(actor_id) if actor_id is not None else None,
        "payload": dict(payload),
    }


def resolve(data: Any, path: str) -> Any:
    """Resolve a dotted path; returns the module-private `_MISSING` sentinel when absent."""
    cur = data
    for seg in path.split("."):
        if isinstance(cur, Mapping):
            if seg not in cur:
                return _MISSING
            cur = cur[seg]
        elif isinstance(cur, list) and seg.isdigit():
            idx = int(seg)
            if idx >= len(cur):
                return _MISSING
            cur = cur[idx]
        else:
            return _MISSING
    return cur


def lookup(data: Any, path: str) -> tuple[bool, Any]:
    """Public form of `resolve`: (found, value)."""
    v = resolve(data, path)
    return (False, None) if v is _MISSING else (True, v)


# --------------------------------------------------------------------------- evaluation
def _num(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, int | float):
        return float(v)
    return None


def _compare(op: str, left: Any, right: Any) -> bool:
    ln, rn = _num(left), _num(right)
    if ln is not None and rn is not None:
        a: Any = ln
        b: Any = rn
    elif isinstance(left, str) and isinstance(right, str):
        a, b = left, right      # lexicographic — works for ISO dates/times
    else:
        return False
    if op == "gt":
        return bool(a > b)
    if op == "gte":
        return bool(a >= b)
    if op == "lt":
        return bool(a < b)
    return bool(a <= b)


def _eq(left: Any, right: Any) -> bool:
    ln, rn = _num(left), _num(right)
    if ln is not None and rn is not None:
        return ln == rn
    return bool(left == right)


def _leaf(cond: Mapping[str, Any], env: Mapping[str, Any]) -> bool:
    op = str(cond["op"])
    value = cond.get("value")
    raw = resolve(env, cond["field"])
    present = raw is not _MISSING and raw is not None
    if op == "exists":
        want = True if value is None else bool(value)
        return present == want
    if not present:
        return op == "ne"
    if op == "eq":
        return _eq(raw, value)
    if op == "ne":
        return not _eq(raw, value)
    if op == "in":
        return isinstance(value, list) and any(_eq(raw, v) for v in value)
    if op == "contains":
        if isinstance(raw, str):
            return isinstance(value, str) and value.lower() in raw.lower()
        if isinstance(raw, list):
            return any(_eq(x, value) for x in raw)
        if isinstance(raw, Mapping):
            return isinstance(value, str) and value in raw
        return False
    return _compare(op, raw, value)


def evaluate(cond: Mapping[str, Any] | None, env: Mapping[str, Any]) -> bool:
    """Evaluate a (validated) condition against an event envelope."""
    if not cond:
        return True
    if "all" in cond:
        return all(evaluate(c, env) for c in cond["all"])
    if "any" in cond:
        return any(evaluate(c, env) for c in cond["any"])
    if "not" in cond:
        return not evaluate(cond["not"], env)
    return _leaf(cond, env)


# --------------------------------------------------------------------------- validation
def validate_condition(cond: Any, path: str = "condition") -> None:
    """Raise RuleError with a precise path when `cond` is not a valid condition."""
    leaves = [0]

    def walk(c: Any, p: str, depth: int) -> None:
        if depth > MAX_DEPTH:
            raise RuleError(p, f"conditions may be nested at most {MAX_DEPTH} levels deep")
        if not isinstance(c, Mapping):
            raise RuleError(p, "must be an object")
        if depth == 0 and not c:
            return
        groups = [k for k in ("all", "any", "not") if k in c]
        if groups:
            if len(c) != 1:
                raise RuleError(p, f"a {groups[0]!r} group must not have other keys (found {sorted(c)})")
            g = groups[0]
            if g == "not":
                walk(c["not"], f"{p}.not", depth + 1)
                return
            children = c[g]
            if not isinstance(children, list):
                raise RuleError(f"{p}.{g}", "must be a list of conditions")
            for i, child in enumerate(children):
                walk(child, f"{p}.{g}[{i}]", depth + 1)
            return
        unknown = set(c) - {"field", "op", "value"}
        if unknown:
            raise RuleError(p, f"unknown keys {sorted(unknown)}; expected all/any/not or field/op/value")
        field = c.get("field")
        if not isinstance(field, str) or not FIELD_RE.match(field):
            raise RuleError(f"{p}.field", "must be a dotted path such as 'payload.priority' or 'actor_id'")
        op = c.get("op")
        if op not in OPS:
            raise RuleError(f"{p}.op", f"must be one of {', '.join(OPS)}")
        value = c.get("value")
        if op == "in" and not isinstance(value, list):
            raise RuleError(f"{p}.value", "'in' needs a list value, e.g. [\"high\", \"urgent\"]")
        if op == "exists" and value is not None and not isinstance(value, bool):
            raise RuleError(f"{p}.value", "'exists' takes true, false or no value")
        if op in ("gt", "gte", "lt", "lte") and (_num(value) is None and not isinstance(value, str)):
            raise RuleError(f"{p}.value", f"'{op}' needs a number or an ISO date/time string")
        if op not in ("exists",) and "value" not in c:
            raise RuleError(f"{p}.value", f"'{op}' needs a value")
        leaves[0] += 1
        if leaves[0] > MAX_LEAVES:
            raise RuleError(path, f"at most {MAX_LEAVES} conditions per rule")

    walk(cond if cond is not None else {}, path, 0)


def validate_trigger(trigger: str) -> None:
    if not isinstance(trigger, str) or not TRIGGER_RE.match(trigger):
        raise RuleError("trigger_type", "must look like 'task.completed@1'")


_TYPE_CHECKS: dict[str, tuple[type, ...]] = {"string": (str,), "number": (int, float), "boolean": (bool,)}


def normalise_schema(schema: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    """`params_schema` entries may be a bare type (``title: string``) or an object
    (``{type, title, description, required, default, enum}``). Return the object form."""
    out: dict[str, dict[str, Any]] = {}
    for name, spec in schema.items():
        if isinstance(spec, str):
            out[name] = {"type": spec, "title": name, "required": False}
        elif isinstance(spec, Mapping):
            d = dict(spec)
            d.setdefault("type", "string")
            d.setdefault("title", name)
            d.setdefault("required", False)
            out[name] = d
        else:
            out[name] = {"type": "string", "title": name, "required": False}
    return out


def validate_params(params: Any, schema: Mapping[str, Any]) -> None:
    if not isinstance(params, Mapping):
        raise RuleError("action_params", "must be an object")
    spec = normalise_schema(schema)
    for name in params:
        if name.startswith("_"):
            raise RuleError(f"action_params.{name}", "keys starting with '_' are reserved")
        if spec and name not in spec:
            raise RuleError(f"action_params.{name}", f"unknown parameter; expected one of {sorted(spec)}")
    for name, s in spec.items():
        v = params.get(name)
        if v is None or v == "":
            if s.get("required"):
                raise RuleError(f"action_params.{name}", "is required")
            continue
        templated = isinstance(v, str) and PLACEHOLDER_RE.search(v) is not None
        t = s.get("type", "string")
        if t == "enum" or "enum" in s:
            options = s.get("enum") or []
            if v not in options and not templated:
                raise RuleError(f"action_params.{name}", f"must be one of {options}")
            continue
        types = _TYPE_CHECKS.get(str(t))
        if types and not templated and (not isinstance(v, types) or (t == "number" and isinstance(v, bool))):
            raise RuleError(f"action_params.{name}", f"must be a {t}")


# --------------------------------------------------------------------------- templating
def _stringify(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int | float):
        return str(v)
    return json.dumps(v, default=str)


def render(value: Any, env: Mapping[str, Any]) -> Any:
    """Replace ``{{path}}`` placeholders in every string inside `value`. Pure substitution, no eval;
    missing paths render as an empty string."""
    if isinstance(value, str):
        return PLACEHOLDER_RE.sub(lambda m: _stringify(lookup(env, m.group(1))[1]), value)
    if isinstance(value, Mapping):
        return {k: render(v, env) for k, v in value.items()}
    if isinstance(value, list):
        return [render(v, env) for v in value]
    return value


def automation_depth(payload: Mapping[str, Any]) -> int:
    d = payload.get("_automation_depth", 0)
    try:
        return max(0, int(d))
    except (TypeError, ValueError):
        return 0
