"""Habits: streak maths (daily + weekly), idempotent check-ins, milestones, water/reading/goals, workspace guard."""

from __future__ import annotations

import uuid
from datetime import date, timedelta

from aayama_api.sdk import fetch_all
from modules.habits.backend import domain

TODAY = date(2026, 11, 25)  # a Wednesday


def days(*offsets: int, n: int = 1) -> dict[date, int]:
    return {TODAY - timedelta(days=o): n for o in offsets}


# ------------------------------------------------------------------ pure streak maths
def test_daily_streak_counts_back_from_today():
    s = domain.streaks("daily", 1, days(0, 1, 2, 4, 5), TODAY)
    assert (s.current, s.best, s.unit) == (3, 3, "day")
    assert s.current_start == TODAY - timedelta(days=2)


def test_daily_streak_survives_until_today_is_over():
    s = domain.streaks("daily", 1, days(1, 2, 3), TODAY)  # not yet checked in today
    assert s.current == 3
    s = domain.streaks("daily", 1, days(2, 3), TODAY)  # missed yesterday → broken
    assert s.current == 0 and s.best == 2 and s.current_start is None


def test_daily_target_needs_enough_count():
    logs = {TODAY: 2, TODAY - timedelta(days=1): 1, TODAY - timedelta(days=2): 3}
    s = domain.streaks("daily", 2, logs, TODAY)
    assert s.current == 1 and s.best == 1
    assert domain.due_today("daily", 3, logs, TODAY)
    assert not domain.due_today("daily", 2, logs, TODAY)


def test_best_streak_ignores_future_and_finds_longest_run():
    logs = days(0, 10, 11, 12, 13, 14, 20)
    logs[TODAY + timedelta(days=1)] = 1
    s = domain.streaks("daily", 1, logs, TODAY)
    assert s.current == 1 and s.best == 5


def test_weekly_streak_in_weeks():
    monday = domain.week_start(TODAY)
    assert monday == date(2026, 11, 23)
    logs: dict[date, int] = {}
    for w in (1, 2, 3):  # three previous weeks, 3 days each
        start = monday - timedelta(weeks=w)
        for d in range(3):
            logs[start + timedelta(days=d)] = 1
    s = domain.streaks("weekly", 3, logs, TODAY)
    assert (s.current, s.best, s.unit) == (3, 3, "week")  # current week in progress doesn't break it
    logs[monday] = 1
    logs[monday + timedelta(days=1)] = 1
    assert domain.streaks("weekly", 3, logs, TODAY).current == 3
    assert domain.period_progress("weekly", logs, TODAY) == 2
    assert domain.due_today("weekly", 3, logs, TODAY)
    logs[TODAY] = 1
    s = domain.streaks("weekly", 3, logs, TODAY)
    assert s.current == 4 and s.current_start == monday - timedelta(weeks=3)
    assert not domain.due_today("weekly", 3, logs, TODAY)


def test_weekly_streak_broken_by_short_week():
    monday = domain.week_start(TODAY)
    logs = {monday - timedelta(weeks=1): 1, monday - timedelta(weeks=2): 1, monday - timedelta(weeks=2, days=-1): 1}
    s = domain.streaks("weekly", 2, logs, TODAY)  # last week only had one day
    assert s.current == 0 and s.best == 1


def test_milestones():
    assert domain.milestones_crossed(6, 7) == [7]
    assert domain.milestones_crossed(7, 8) == []
    assert domain.milestones_crossed(0, 100) == [7, 30, 100]
    assert domain.book_progress(50, 200) == 25 and domain.book_progress(10, None) == 0


# ------------------------------------------------------------------ API
def base(ws):
    return f"/api/v1/workspaces/{ws['id']}/habits"


async def test_check_in_is_idempotent_per_day(api, make_user, engine):
    u = await make_user("habit")
    ws = await api.create_workspace(u, "Me", modules=["habits"])
    h = await api.req("POST", base(ws), u, 201, json={"name": "Workout"})
    today = (await api.req("GET", base(ws), u, 200))["today"]
    r1 = await api.req("PUT", f"{base(ws)}/{h['id']}/check-ins/{today}", u, 200)
    r2 = await api.req("PUT", f"{base(ws)}/{h['id']}/check-ins/{today}", u, 200)
    assert r1["created"] and not r2["created"]
    assert r2["habit"]["current_streak"] == 1 and r2["habit"]["done_today"] and not r2["habit"]["due_today"]
    async with engine.begin() as conn:
        n = await fetch_all(conn, "select count(*) as n from habits.habit_logs where habit_id = :h", h=uuid.UUID(h["id"]))
        ev = await fetch_all(conn, "select payload from core.outbox where workspace_id = :w and type = 'habit.checked_in'",
                             w=uuid.UUID(ws["id"]))
    assert n[0]["n"] == 1 and len(ev) == 1 and ev[0]["payload"]["habit_id"] == h["id"]
    # undo, then future dates are rejected
    undone = await api.req("DELETE", f"{base(ws)}/{h['id']}/check-ins/{today}", u, 200)
    assert undone["current_streak"] == 0
    future = (date.fromisoformat(today) + timedelta(days=3)).isoformat()
    await api.req("PUT", f"{base(ws)}/{h['id']}/check-ins/{future}", u, 422)
    await api.req("PUT", f"{base(ws)}/{h['id']}/check-ins/{today}", u, 422, json={"count": 1.5})


async def test_streak_milestone_emitted_once(api, make_user, engine):
    u = await make_user("streak")
    ws = await api.create_workspace(u, "Streaks", modules=["habits"])
    h = await api.req("POST", base(ws), u, 201, json={"name": "Meditate"})
    today = date.fromisoformat((await api.req("GET", base(ws), u, 200))["today"])
    for i in range(6, 0, -1):
        await api.req("PUT", f"{base(ws)}/{h['id']}/check-ins/{today - timedelta(days=i)}", u, 200)
    r = await api.req("PUT", f"{base(ws)}/{h['id']}/check-ins/{today}", u, 200)
    assert r["milestones"] == [7] and r["habit"]["current_streak"] == 7
    # toggling today off and on again in the same run does not re-announce the milestone
    await api.req("DELETE", f"{base(ws)}/{h['id']}/check-ins/{today}", u, 200)
    again = await api.req("PUT", f"{base(ws)}/{h['id']}/check-ins/{today}", u, 200)
    assert again["milestones"] == []
    async with engine.begin() as conn:
        rows = await fetch_all(conn, "select payload from core.outbox where workspace_id = :w "
                                     "and type = 'habit.streak_milestone'", w=uuid.UUID(ws["id"]))
    assert [r["payload"]["milestone"] for r in rows] == [7]


async def test_weekly_habit_and_listing(api, make_user):
    u = await make_user("weekly")
    ws = await api.create_workspace(u, "Weekly", modules=["habits"])
    await api.req("POST", base(ws), u, 422, json={"name": "Run", "cadence": "weekly", "target_per_period": 8})
    h = await api.req("POST", base(ws), u, 201, json={"name": "Run", "cadence": "weekly", "target_per_period": 3})
    assert h["streak_unit"] == "week" and h["due_today"]
    await api.req("PATCH", f"{base(ws)}/{h['id']}", u, 200, json={"archived": True})
    assert (await api.req("GET", base(ws), u, 200))["items"] == []
    assert len((await api.req("GET", f"{base(ws)}?archived=true", u, 200))["items"]) == 1


async def test_water_reading_and_goals(api, make_user):
    u = await make_user("water")
    ws = await api.create_workspace(u, "Wellbeing", modules=["habits"])
    w = await api.req("GET", f"{base(ws)}/water", u, 200)
    assert w["ml"] == 0 and w["goal_ml"] == 2000 and len(w["history"]) == 7
    for _ in range(3):
        w = await api.req("POST", f"{base(ws)}/water", u, 200, json={"ml": 250})
    assert w["ml"] == 750 and w["percent"] == 37
    w = await api.req("POST", f"{base(ws)}/water", u, 200, json={"ml": -1000})
    assert w["ml"] == 0  # never negative
    w = await api.req("PUT", f"{base(ws)}/settings", u, 200, json={"water_goal_ml": 3000})
    assert w["goal_ml"] == 3000

    await api.req("POST", f"{base(ws)}/books/current/sessions", u, 422, json={"pages": 20})
    book = await api.req("POST", f"{base(ws)}/books", u, 201, json={"title": "Dune", "total_pages": 100})
    b = await api.req("POST", f"{base(ws)}/books/current/sessions", u, 200, json={"pages": 40})
    assert b["id"] == book["id"] and b["progress_percent"] == 40 and b["status"] == "reading"
    b = await api.req("POST", f"{base(ws)}/books/{book['id']}/sessions", u, 200, json={"pages": 60})
    assert b["status"] == "finished" and b["progress_percent"] == 100

    g = await api.req("POST", f"{base(ws)}/learning-goals", u, 201, json={"title": "Learn Rust", "progress_percent": 10})
    await api.req("PATCH", f"{base(ws)}/learning-goals/{g['id']}", u, 422, json={"progress_percent": 120})
    g = await api.req("PATCH", f"{base(ws)}/learning-goals/{g['id']}", u, 200, json={"progress_percent": 55})
    assert g["progress_percent"] == 55
    await api.req("DELETE", f"{base(ws)}/learning-goals/{g['id']}", u, 204)


async def test_not_allowed_in_organisation_workspaces(api, make_user):
    u, outsider = await make_user("org"), await make_user("out")
    org = await api.create_org(u, "Habit Org")
    ws = await api.create_workspace(u, "Office", org_id=org["id"], modules=["habits"])
    assert "habits" not in ws["modules"]  # silently skipped at creation
    r = await api.req("PUT", f"/api/v1/workspaces/{ws['id']}/modules/habits", u, 422, json={"enabled": True})
    assert "not available" in r["detail"]
    await api.req("GET", f"/api/v1/workspaces/{ws['id']}/habits", u, 404)
    personal = await api.create_workspace(u, "Mine", modules=["habits"])
    await api.req("GET", f"/api/v1/workspaces/{personal['id']}/habits", outsider, 404)
