"""Tasks module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule

from .events import on_action_item
from .ports import TasksPort, TasksPortImpl
from .router import router
from .service import (
    create_task_action,
    on_purge,
    project_stats,
    resolve_milestones,
    resolve_tasks,
    search,
)

module = BackendModule(
    router=router,
    port=TasksPortImpl(),
    event_handlers={"meeting.action_item_created@1": on_action_item},
    linkables={"task": resolve_tasks, "milestone": resolve_milestones},
    search=search,
    actions={"tasks.create_task": create_task_action},
    on_purge=on_purge,
    project_stats=project_stats,
)

__all__ = ["TasksPort", "module"]
