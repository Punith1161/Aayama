"""Transactional outbox: delivery, idempotency, retries and dead-lettering."""

import uuid

from aayama_api.core.db import fetch_one
from aayama_api.core.events import Dispatcher, EventBus, publish


async def test_outbox_delivery_idempotent_and_dead_letter(engine):
    seen: list[str] = []
    calls = {"bad": 0}

    async def good(conn, ev):
        seen.append(ev.payload["n"])

    async def bad(conn, ev):
        calls["bad"] += 1
        raise RuntimeError("boom")

    bus = EventBus()
    marker = uuid.uuid4().hex
    bus.subscribe(f"good{marker}", f"test{marker}.happened@1", good)
    d = Dispatcher(engine, bus, max_attempts=2)
    async with engine.begin() as conn:
        await publish(conn, f"test{marker}.happened", {"n": "one"}, workspace_id=None, actor_id=None)
    await d.drain()
    await d.drain()
    assert seen == ["one"]

    bus.subscribe(f"bad{marker}", f"test{marker}.failed@1", bad)
    async with engine.begin() as conn:
        eid = await publish(conn, f"test{marker}.failed", {}, workspace_id=None, actor_id=None)
    for _ in range(3):
        async with engine.begin() as conn:
            await conn.exec_driver_sql(
                f"update core.outbox set occurred_at = now() - interval '1 hour' where id = '{eid}'")
        await d.process_batch()
    async with engine.begin() as conn:
        row = await fetch_one(conn, "select attempts, dead_lettered_at from core.outbox where id = :i", i=eid)
    assert row["attempts"] == 2 and row["dead_lettered_at"] is not None and calls["bad"] == 2


async def test_rollback_discards_event(engine):
    marker = uuid.uuid4().hex
    try:
        async with engine.begin() as conn:
            await publish(conn, f"rb{marker}.x", {}, workspace_id=None, actor_id=None)
            raise RuntimeError("business write failed")
    except RuntimeError:
        pass
    async with engine.begin() as conn:
        assert await fetch_one(conn, "select 1 from core.outbox where type = :t", t=f"rb{marker}.x") is None
