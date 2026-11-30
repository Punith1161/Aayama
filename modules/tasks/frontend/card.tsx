"use client";
import * as React from "react";
import { CheckSquare, MessageSquare } from "lucide-react";
import { Avatar, Badge, cn } from "@aayama/ui";
import { PRIORITY_LABEL, PRIORITY_TONE, dueState, formatDue, type Task } from "./api";

export function DueBadge({ task }: { task: Pick<Task, "due_date" | "status"> }) {
  if (!task.due_date) return null;
  const s = dueState(task);
  const tone = s === "overdue" ? "danger" : s === "today" ? "warning" : "neutral";
  return (
    <Badge tone={tone} className="shrink-0 tabular-nums">
      {s === "overdue" ? "Overdue · " : s === "today" ? "Today · " : ""}{formatDue(task.due_date)}
    </Badge>
  );
}

export function TaskCardBody({ task, showProject }: { task: Task; showProject?: boolean }) {
  return (
    <div className="grid min-w-0 gap-2">
      <p title={task.title} className={cn("line-clamp-3 text-sm font-medium leading-snug [overflow-wrap:anywhere]", task.status === "done" && "text-[var(--muted)] line-through")}>{task.title}</p>
      {showProject && task.project_name && <p className="truncate text-xs text-[var(--muted)]" title={task.project_name}>{task.project_name}</p>}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {task.priority !== "medium" && <Badge tone={PRIORITY_TONE[task.priority]}>{PRIORITY_LABEL[task.priority]}</Badge>}
        <DueBadge task={task} />
        {task.assignee && !task.accepted_at && task.status !== "done" && <Badge tone="warning">New</Badge>}
        {task.labels.slice(0, 3).map((l) => <Badge key={l.id} className="max-w-32" title={l.name}>#{l.name}</Badge>)}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-[var(--muted)]">
          {task.subtasks_total > 0 && <span className="inline-flex items-center gap-0.5"><CheckSquare className="size-3" aria-hidden />{task.subtasks_done}/{task.subtasks_total}<span className="sr-only"> checklist items done</span></span>}
          {task.comment_count > 0 && <span className="inline-flex items-center gap-0.5"><MessageSquare className="size-3" aria-hidden />{task.comment_count}<span className="sr-only"> comments</span></span>}
          {task.assignee && <Avatar name={task.assignee.display_name} src={task.assignee.avatar_url} size={20} />}
        </span>
      </div>
    </div>
  );
}
