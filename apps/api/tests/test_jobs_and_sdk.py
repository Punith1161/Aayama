"""Scheduled jobs run once per interval; storage double; action registry surface."""

import uuid
from pathlib import Path

from aayama_api.core.jobs import JobRunner
from aayama_api.core.module_api import BackendModule, ScheduledJob
from aayama_api.core.permissions.policies import PolicyTable
from aayama_api.core.registry import ModuleRegistry
from aayama_api.core.storage import MemoryStorage, StorageError, check_upload, object_path


async def test_job_runs_once_per_interval(engine, tmp_path: Path):
    calls = []

    async def job(conn):
        calls.append(1)
        return 7

    root = tmp_path / "jobmods"
    (root / "j").mkdir(parents=True)
    (root / "j" / "module.yaml").write_text("key: j\nversion: 1.0.0\nname: J\ncategory: work\ndescription: x\n")
    reg = ModuleRegistry(PolicyTable())
    reg.discover(root)
    key = f"j.job_{uuid.uuid4().hex[:6]}"
    reg.modules["j"].backend = BackendModule(jobs={key: ScheduledJob(handler=job, every_minutes=60)})
    runner = JobRunner(engine, reg)
    assert await runner.run_job(key) == 7
    assert await runner.run_job(key) is None          # not due yet
    assert await runner.run_job(key, force=True) == 7
    assert len(calls) == 2


async def test_storage_double_and_checks():
    s = MemoryStorage()
    ws = uuid.uuid4()
    path = object_path(ws, "documents", "My Report (final).pdf")
    assert path.startswith(f"{ws}/documents/") and path.endswith("My_Report__final_.pdf")
    up = await s.signed_upload("documents", path)
    assert up.path == path and "documents" in await s.signed_download("documents", path)
    check_upload("application/pdf", 1000)
    for bad in (("application/x-msdownload", 10), ("application/pdf", 0), ("image/png", 10**9)):
        try:
            check_upload(*bad)
            raise AssertionError("should reject")
        except StorageError:
            pass
