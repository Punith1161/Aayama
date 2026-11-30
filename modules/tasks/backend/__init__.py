"""Tasks module — public index. Other code may import only from here."""

from __future__ import annotations

from aayama_api.sdk import BackendModule, ScheduledJob

from .events import on_action_item, on_worklog_logged
from .ports import TasksPort, TasksPortImpl
from .router import router
from .service import (
    create_task_action,
    due_reminders,
    on_purge,
    project_stats,
    resolve_milestones,
    resolve_tasks,
    search,
)

module = BackendModule(
    router=router,
    port=TasksPortImpl(),
    event_handlers={"meeting.action_item_created@1": on_action_item, "worklog.logged@1": on_worklog_logged},
    linkables={"task": resolve_tasks, "milestone": resolve_milestones},
    search=search,
    actions={"tasks.create_task": create_task_action},
    on_purge=on_purge,
    project_stats=project_stats,
    jobs={"tasks.due_reminders": ScheduledJob(handler=due_reminders, every_minutes=60)},
)

__all__ = ["TasksPort", "module"]
