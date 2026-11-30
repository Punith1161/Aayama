"""Pure unit tests for the condition language, validation and templating."""

import uuid
from datetime import UTC, datetime

import pytest

from modules.automations.backend import domain
from modules.automations.backend.domain import RuleError, evaluate, render, validate_condition, validate_params

ENV = domain.envelope(
    id=uuid.UUID(int=1), type="task.completed", version=1, occurred_at=datetime(2026, 12, 1, tzinfo=UTC),
    workspace_id=uuid.UUID(int=2), actor_id=uuid.UUID(int=3),
    payload={"title": "Ship it", "priority": "high", "points": 5, "tags": ["urgent", "web"], "done": True,
             "due": "2026-12-05", "meta": {"source": "board", "nested": {"n": 2}}, "nothing": None,
             "items": [{"id": "a"}, {"id": "b"}]},
)


def leaf(field, op, value=None, **kw):
    d = {"field": field, "op": op, **kw}
    if value is not None or op not in ("exists",):
        d["value"] = value
    return d


@pytest.mark.parametrize(("cond", "expected"), [
    (leaf("payload.priority", "eq", "high"), True),
    (leaf("payload.priority", "eq", "low"), False),
    (leaf("payload.points", "eq", 5.0), True),
    (leaf("payload.done", "eq", True), True),
    (leaf("payload.priority", "ne", "low"), True),
    (leaf("payload.priority", "ne", "high"), False),
    (leaf("payload.priority", "in", ["high", "urgent"]), True),
    (leaf("payload.priority", "in", ["low"]), False),
    (leaf("payload.title", "contains", "ship"), True),          # case-insensitive substring
    (leaf("payload.title", "contains", "nope"), False),
    (leaf("payload.tags", "contains", "urgent"), True),          # list membership
    (leaf("payload.tags", "contains", "mobile"), False),
    (leaf("payload.meta", "contains", "source"), True),          # object key
    (leaf("payload.points", "gt", 4), True),
    (leaf("payload.points", "gt", 5), False),
    (leaf("payload.points", "gte", 5), True),
    (leaf("payload.points", "lt", 6), True),
    (leaf("payload.points", "lte", 4), False),
    (leaf("payload.due", "lt", "2026-12-31"), True),             # ISO strings compare lexicographically
    (leaf("payload.points", "gt", "4"), False),                  # type mismatch never matches
    (leaf("payload.done", "gt", 0), False),                      # booleans are not numbers
    (leaf("payload.title", "exists"), True),
    (leaf("payload.missing", "exists"), False),
    (leaf("payload.missing", "exists", False), True),
    (leaf("payload.nothing", "exists"), False),                  # null counts as missing
    (leaf("type", "eq", "task.completed"), True),
    (leaf("key", "eq", "task.completed@1"), True),
    (leaf("actor_id", "eq", str(uuid.UUID(int=3))), True),
    (leaf("payload.meta.nested.n", "eq", 2), True),
    (leaf("payload.items.1.id", "eq", "b"), True),
    (leaf("payload.items.9.id", "eq", "b"), False),
])
def test_leaf_operators(cond, expected):
    validate_condition(cond)
    assert evaluate(cond, ENV) is expected


@pytest.mark.parametrize("op", ["eq", "in", "contains", "gt", "gte", "lt", "lte"])
def test_missing_field_is_false_for_comparisons(op):
    value = ["x"] if op == "in" else ("x" if op in ("eq", "contains") else 1)
    assert evaluate({"field": "payload.missing.deep", "op": op, "value": value}, ENV) is False


def test_missing_field_ne_is_true():
    assert evaluate({"field": "payload.missing", "op": "ne", "value": "x"}, ENV) is True


def test_empty_condition_always_true():
    assert evaluate({}, ENV) is True
    assert evaluate(None, ENV) is True
    validate_condition({})


def test_groups_and_nesting():
    hi = leaf("payload.priority", "eq", "high")
    lo = leaf("payload.priority", "eq", "low")
    assert evaluate({"all": [hi, leaf("payload.points", "gte", 5)]}, ENV)
    assert not evaluate({"all": [hi, lo]}, ENV)
    assert evaluate({"any": [lo, hi]}, ENV)
    assert not evaluate({"any": [lo]}, ENV)
    assert evaluate({"all": []}, ENV) is True
    assert evaluate({"any": []}, ENV) is False
    assert evaluate({"not": lo}, ENV)
    nested = {"all": [{"any": [lo, {"not": {"not": hi}}]}, {"not": {"all": [lo, hi]}}]}
    validate_condition(nested)
    assert evaluate(nested, ENV)


@pytest.mark.parametrize(("cond", "path_fragment"), [
    ([], "condition"),
    ({"all": "x"}, "condition.all"),
    ({"all": [{"field": "payload.x", "op": "between", "value": 1}]}, "condition.all[0].op"),
    ({"any": [{"field": "bad path!", "op": "eq", "value": 1}]}, "condition.any[0].field"),
    ({"field": "payload.p", "op": "in", "value": "high"}, "condition.value"),
    ({"field": "payload.p", "op": "gt", "value": [1]}, "condition.value"),
    ({"field": "payload.p", "op": "eq"}, "condition.value"),
    ({"field": "payload.p", "op": "exists", "value": "yes"}, "condition.value"),
    ({"field": "payload.p", "op": "eq", "value": 1, "extra": 1}, "condition"),
    ({"all": [], "any": []}, "condition"),
    ({"not": "x"}, "condition.not"),
])
def test_invalid_conditions_have_helpful_paths(cond, path_fragment):
    with pytest.raises(RuleError) as ei:
        validate_condition(cond)
    assert ei.value.path == path_fragment


def test_depth_and_leaf_limits():
    deep: dict = {"field": "type", "op": "exists"}
    for _ in range(domain.MAX_DEPTH + 1):
        deep = {"not": deep}
    with pytest.raises(RuleError, match="nested"):
        validate_condition(deep)
    many = {"all": [{"field": "type", "op": "exists"}] * (domain.MAX_LEAVES + 1)}
    with pytest.raises(RuleError, match="at most"):
        validate_condition(many)


def test_trigger_validation():
    domain.validate_trigger("task.completed@1")
    for bad in ("task.completed", "Task.done@1", "x@1", "*"):
        with pytest.raises(RuleError):
            domain.validate_trigger(bad)


def test_render_templates_safely():
    params = {"title": "Done: {{payload.title}} by {{ actor_id }}", "body": "{{payload.points}} pts, {{payload.missing}}!",
              "list": ["{{payload.priority}}"], "n": 3, "obj": "{{payload.meta.nested}}",
              "evil": "{{__import__('os')}} {{payload.__class__}}"}
    out = render(params, ENV)
    assert out["title"] == f"Done: Ship it by {uuid.UUID(int=3)}"
    assert out["body"] == "5 pts, !"
    assert out["list"] == ["high"]
    assert out["n"] == 3
    assert out["obj"] == '{"n": 2}'
    assert out["evil"] == "{{__import__('os')}} "   # not a placeholder → left alone; unknown path → empty


def test_validate_params_against_schema():
    schema = {"user": {"type": "string", "required": True}, "title": "string", "count": {"type": "number"},
              "flag": {"type": "boolean"}, "level": {"type": "enum", "enum": ["a", "b"]}}
    validate_params({"user": "actor", "title": "x", "count": 2, "flag": True, "level": "a"}, schema)
    validate_params({"user": "actor", "count": "{{payload.points}}"}, schema)   # templated value allowed
    with pytest.raises(RuleError, match="required"):
        validate_params({"title": "x"}, schema)
    with pytest.raises(RuleError, match="number"):
        validate_params({"user": "a", "count": "two"}, schema)
    with pytest.raises(RuleError, match="number"):
        validate_params({"user": "a", "count": True}, schema)
    with pytest.raises(RuleError, match="boolean"):
        validate_params({"user": "a", "flag": "yes"}, schema)
    with pytest.raises(RuleError, match="one of"):
        validate_params({"user": "a", "level": "c"}, schema)
    with pytest.raises(RuleError, match="unknown parameter"):
        validate_params({"user": "a", "nope": 1}, schema)
    with pytest.raises(RuleError, match="reserved"):
        validate_params({"user": "a", "_automation_depth": 0}, schema)


def test_automation_depth_parsing():
    assert domain.automation_depth({}) == 0
    assert domain.automation_depth({"_automation_depth": 2}) == 2
    assert domain.automation_depth({"_automation_depth": "bad"}) == 0
