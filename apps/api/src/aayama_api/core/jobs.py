"""Scheduled module jobs. Each job runs at most once per interval across all replicas
(Postgres advisory lock + core.job_runs bookkeeping)."""

from __future__ import annotations

import asyncio
import contextlib
import logging

from sqlalchemy.ext.asyncio import AsyncEngine

from aayama_api.core.db import execute, fetch_val
from aayama_api.core.registry import ModuleRegistry

log = logging.getLogger("aayama.jobs")


class JobRunner:
    def __init__(self, engine: AsyncEngine, registry: ModuleRegistry) -> None:
        self.engine = engine
        self.registry = registry
        self._task: asyncio.Task[None] | None = None
        self._stop = asyncio.Event()

    def all_jobs(self) -> dict[str, tuple[str, int]]:
        return {k: (m, j.every_minutes) for m in self.registry.order
                for k, j in self.registry.modules[m].backend.jobs.items()}

    async def run_job(self, key: str, *, force: bool = False) -> int | None:
        module_key, every = self.all_jobs()[key]
        job = self.registry.modules[module_key].backend.jobs[key]
        async with self.engine.begin() as conn:
            if not await fetch_val(conn, "select pg_try_advisory_xact_lock(hashtext(:k))", k=key):
                return None
            due = force or await fetch_val(
                conn,
                """select coalesce((select last_started_at < now() - make_interval(mins => :m)
                                    from core.job_runs where job_key = :k), true)""",
                k=key, m=every,
            )
            if not due:
                return None
            await execute(conn, """insert into core.job_runs (job_key, last_started_at) values (:k, now())
                                   on conflict (job_key) do update set last_started_at = now()""", k=key)
        try:
            async with self.engine.begin() as conn:
                n = await job.handler(conn)
            err = None
        except Exception as exc:
            log.exception("job failed", extra={"event": key})
            n, err = None, repr(exc)[:2000]
        async with self.engine.begin() as conn:
            await execute(conn, "update core.job_runs set last_finished_at = now(), last_result = :n, last_error = :e "
                                "where job_key = :k", n=n, e=err, k=key)
        return n

    async def tick(self) -> None:
        for key in self.all_jobs():
            await self.run_job(key)

    async def run_forever(self, interval: float) -> None:
        while not self._stop.is_set():
            try:
                await self.tick()
            except Exception:
                log.exception("job tick failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stop.wait(), timeout=interval)

    def start(self, interval: float) -> None:
        self._stop.clear()
        self._task = asyncio.create_task(self.run_forever(interval))

    async def stop(self) -> None:
        self._stop.set()
        if self._task:
            await self._task
