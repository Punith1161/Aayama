"use client";
import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Checkbox } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, PageHeader, defineModule, toast,
  type ModulePageProps, type ProjectTabProps, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { tasksApi, tk, type Task, type TaskFilters } from "./api";
import { DueBadge } from "./card";
import { ProjectMilestones } from "./milestones";
import { taskCapture } from "./quick-capture";
import { ProjectTeam } from "./team";
import { TasksView } from "./views";

function TasksPage({ workspace: ws }: ModulePageProps) {
  React.useEffect(() => { document.title = `Tasks · ${ws.name}`; }, [ws.name]);
  return (
    <>
      <PageHeader title="Tasks" icon="check-square" description="Everything that needs doing in this workspace." />
      <TasksView ws={ws} showProject />
    </>
  );
}

function ProjectTasks({ workspace, project }: ProjectTabProps) {
  return <TasksView ws={workspace} projectId={project.id} />;
}

/** Compact, read-mostly task list used by widgets and the Today section. */
function CompactTasks({ ws, filters, empty, limit }: { ws: WorkspaceInfo; filters: TaskFilters; empty: string; limit: number }) {
  const qc = useQueryClient();
  const key = tk.list(ws.id, { ...filters, sort: "due" });
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: key,
    queryFn: async () => (await tasksApi.page(ws.id, { ...filters, sort: "due" }, undefined, limit)).items,
  });
  const complete = useMutation({
    mutationFn: (t: Task) => tasksApi.update(ws.id, t.id, { status: "done" }),
    onMutate: async (t) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Task[]>(key);
      qc.setQueryData<Task[]>(key, (list) => list?.filter((x) => x.id !== t.id));
      return { prev };
    },
    onError: (e, _t, ctx) => { qc.setQueryData(key, ctx?.prev); toast.error(e instanceof ApiError ? e.message : "Couldn't complete the task"); },
    onSuccess: (_r, t) => toast.success(`Completed “${t.title}”`),
    onSettled: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
  });
  if (isLoading) return <LoadingRows rows={3} />;
  if (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return <p className="text-sm text-[var(--muted)]">Not available.</p>;
    return <ErrorState error={error} retry={refetch} />;
  }
  if (!data?.length) {
    return <p className="text-sm text-[var(--muted)]">{empty} <Link className="underline" href={`/w/${ws.slug}/tasks`}>Open tasks</Link></p>;
  }
  return (
    <ul className="grid gap-1.5">
      {data.map((t) => (
        <li key={t.id} className="flex min-w-0 items-center gap-2 text-sm">
          <Checkbox checked={false} onCheckedChange={() => complete.mutate(t)} aria-label={`Complete ${t.title}`} />
          <Link href={`/w/${ws.slug}/${t.path}`} title={t.title} className="min-w-0 flex-1 truncate hover:underline">{t.title}</Link>
          <span className="shrink-0"><DueBadge task={t} /></span>
        </li>
      ))}
    </ul>
  );
}

const WIDGET_FILTERS: Record<string, { filters: TaskFilters; empty: string }> = {
  "tasks.my_open": { filters: { assignee: "me", open: true }, empty: "Nothing assigned to you. Nice." },
  "tasks.due_soon": { filters: { due: "soon" }, empty: "Nothing due in the next 7 days." },
  "tasks.overdue": { filters: { due: "overdue" }, empty: "No overdue tasks." },
};

function TaskWidget({ workspace, widgetId, size }: WidgetProps) {
  const cfg = WIDGET_FILTERS[widgetId] ?? WIDGET_FILTERS["tasks.my_open"]!;
  return <CompactTasks ws={workspace} filters={cfg.filters} empty={cfg.empty} limit={Math.max(3, size.h * 2)} />;
}

function TodayTasks({ workspace }: { workspace: WorkspaceInfo }) {
  return (
    <section aria-label="My tasks due today or overdue" className="grid gap-2">
      <h3 className="aay-section-title text-sm font-semibold">Tasks due today</h3>
      <CompactTasks ws={workspace} filters={{ assignee: "me", due: "today_or_overdue" }} empty="No tasks due today." limit={10} />
    </section>
  );
}

export default defineModule({
  key: "tasks",
  pages: { tasks: TasksPage },
  widgets: { "tasks.my_open": TaskWidget, "tasks.due_soon": TaskWidget, "tasks.overdue": TaskWidget },
  projectTabs: [
    { key: "tasks", label: "Tasks", order: 10, Component: ProjectTasks },
    { key: "milestones", label: "Milestones", order: 11, Component: ProjectMilestones },
    { key: "team", label: "Team", order: 12, Component: ProjectTeam },
  ],
  Today: TodayTasks,
  quickCapture: [taskCapture],
});
