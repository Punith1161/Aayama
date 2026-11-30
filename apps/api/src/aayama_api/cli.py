"""Operational CLI: `python -m aayama_api.cli <command>`.

  run-job <key>          run a module job now (ignores its schedule)
  drain-outbox           deliver all pending events once
  replay-dead-letters    re-queue dead-lettered events
  list-jobs              show registered jobs
"""

from __future__ import annotations

import asyncio
import sys

from aayama_api.core.db import get_engine
from aayama_api.core.events import replay_dead_letters
from aayama_api.core.jobs import JobRunner
from aayama_api.main import build_dispatcher, build_registry


async def main(argv: list[str]) -> int:
    reg = build_registry()
    from aayama_api.core.registry import set_registry
    set_registry(reg)
    cmd = argv[0] if argv else "help"
    if cmd == "run-job" and len(argv) == 2:
        print(await JobRunner(get_engine(), reg).run_job(argv[1], force=True))
    elif cmd == "list-jobs":
        for k, (m, every) in JobRunner(get_engine(), reg).all_jobs().items():
            print(f"{k}\t{m}\tevery {every} min")
    elif cmd == "drain-outbox":
        await build_dispatcher(reg).drain(max_rounds=1000)
    elif cmd == "replay-dead-letters":
        async with get_engine().begin() as conn:
            print(await replay_dead_letters(conn))
    else:
        print(__doc__)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
