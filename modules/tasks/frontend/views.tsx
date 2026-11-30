"use client";
import * as React from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KanbanSquare, List, Plus } from "lucide-react";
import { Button, Card, Checkbox, Dialog, DialogContent, DialogFooter, Field, Input, NativeSelect, Textarea, cn } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, PicoEmpty, newIdempotencyKey, toast, usePermission, usePermissions,
  type WorkspaceInfo,
} from "@aayama/sdk";
import { Board } from "./board";
import { TaskCardBody } from "./card";
import { TaskDrawer } from "./drawer";
import { PRIORITY_LABEL, STATUSES, tasksApi, tk, type Status, type Task, type TaskFilters } from "./api";
import { useOpenTask, useQueryState } from "./url";

export function NewTaskDialog({ ws, open, onOpenChange, projectId, defaultStatus = "todo" }: {
  ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void; projectId?: string; defaultStatus?: Status;
}) {
  const qc = useQueryClient();
  const openTask = useOpenTask();
  const empty = { title: "", description: "", priority: "medium", due_date: "", assignee_id: "", status: defaultStatus as string };
  const [form, setForm] = React.useState(empty);
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const canAssign = usePermission("task.assign", { projectId });
  const people = useQuery({ queryKey: tk.assignees(ws.id, projectId), queryFn: () => tasksApi.assignees(ws.id, projectId), enabled: open && canAssign });
  const create = useMutation({
    mutationFn: () => tasksApi.create(ws.id, {
      title: form.title.trim(), description: form.description, priority: form.priority, status: form.status,
      due_date: form.due_date || undefined, assignee_id: form.assignee_id || undefined, project_id: projectId,
    }, idem),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: tk.all(ws.id) });
      qc.invalidateQueries({ queryKey: ["workspace", ws.id, "projects"] });
      onOpenChange(false);
      setForm(empty);
      setIdem(newIdempotencyKey());
      toast.success("Task created", { action: { label: "Open", onClick: () => openTask(t.id) } });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't create the task"),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New task" description={projectId ? "Added to this project." : "Added to this workspace."}>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (form.title.trim()) create.mutate(); }}>
          <Field id="nt-title" label="Title"><Input autoFocus required maxLength={300} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Call the bank" /></Field>
          <Field id="nt-desc" label="Description"><Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field id="nt-status" label="Status">
              <NativeSelect value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </NativeSelect>
            </Field>
            <Field id="nt-priority" label="Priority">
              <NativeSelect value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </NativeSelect>
            </Field>
            <Field id="nt-due" label="Due"><Input type="date" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} /></Field>
          </div>
          {canAssign && (
            <Field id="nt-assignee" label="Assignee">
              <NativeSelect value={form.assignee_id} onChange={(e) => setForm({ ...form, assignee_id: e.target.value })}>
                <option value="">Unassigned</option>
                {(people.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
              </NativeSelect>
            </Field>
          )}
          <DialogFooter><Button type="submit" loading={create.isPending} disabled={!form.title.trim()}>Create task</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ListRow({ ws, task, canEdit, listKey, showProject }: { ws: WorkspaceInfo; task: Task; canEdit: boolean; listKey: readonly unknown[]; showProject?: boolean }) {
  const qc = useQueryClient();
  const openTask = useOpenTask();
  const toggle = useMutation({
    mutationFn: () => tasksApi.update(ws.id, task.id, { status: task.status === "done" ? "todo" : "done" }),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: listKey });
      const prev = qc.getQueryData(listKey);
      qc.setQueryData<{ pages: { items: Task[] }[] }>(listKey, (old) => old && {
        ...old, pages: old.pages.map((p) => ({ ...p, items: p.items.map((t) => (t.id === task.id ? { ...t, status: t.status === "done" ? "todo" : "done" } : t)) })),
      });
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(listKey, ctx?.prev); toast.error(e instanceof ApiError ? e.message : "Couldn't update"); },
    onSettled: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
  });
  return (
    <li className="flex items-start gap-3 px-4 py-3 hover:bg-[var(--surface-2)]">
      <Checkbox className="mt-0.5" checked={task.status === "done"} disabled={!canEdit} onCheckedChange={() => toggle.mutate()}
        aria-label={task.status === "done" ? `Reopen ${task.title}` : `Complete ${task.title}`} />
      <button type="button" className="min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" onClick={() => openTask(task.id)}>
        <TaskCardBody task={task} showProject={showProject} />
      </button>
      <span className="hidden text-xs text-[var(--muted)] sm:inline">{STATUSES.find((s) => s.key === task.status)?.label}</span>
    </li>
  );
}

function Toolbar({ ws, projectId, view, onNew, canCreate }: { ws: WorkspaceInfo; projectId?: string; view: string; onNew: () => void; canCreate: boolean }) {
  const { params, set } = useQueryState();
  const labels = useQuery({ queryKey: tk.labels(ws.id), queryFn: () => tasksApi.labels(ws.id) });
  const [q, setQ] = React.useState(params.get("q") ?? "");
  React.useEffect(() => {
    const t = setTimeout(() => { if ((params.get("q") ?? "") !== q) set({ q }); }, 300);
    return () => clearTimeout(t);
  }, [q, params, set]);
  const sel = "w-auto min-w-28 h-8 text-xs";
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <div role="group" aria-label="View" className="inline-flex rounded-[var(--radius-md)] border border-[var(--border)] p-0.5">
        {[{ k: "board", l: "Board", I: KanbanSquare }, { k: "list", l: "List", I: List }].map(({ k, l, I }) => (
          <button key={k} type="button" aria-pressed={view === k} onClick={() => set({ view: k === "board" ? null : k })}
            className={cn("inline-flex items-center gap-1 rounded px-2 py-1 text-xs", view === k ? "bg-[var(--surface-2)] font-medium" : "text-[var(--muted)]")}>
            <I className="size-3.5" aria-hidden />{l}
          </button>
        ))}
      </div>
      <label htmlFor="tf-q" className="sr-only">Search tasks</label>
      <Input id="tf-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="h-8 w-40 text-xs" />
      <label htmlFor="tf-status" className="sr-only">Status</label>
      <NativeSelect id="tf-status" className={sel} value={params.get("status") ?? ""} onChange={(e) => set({ status: e.target.value })}>
        <option value="">Any status</option>
        {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
      </NativeSelect>
      <label htmlFor="tf-assignee" className="sr-only">Assignee</label>
      <NativeSelect id="tf-assignee" className={sel} value={params.get("assignee") ?? ""} onChange={(e) => set({ assignee: e.target.value })}>
        <option value="">Anyone</option><option value="me">Assigned to me</option><option value="none">Unassigned</option>
      </NativeSelect>
      <label htmlFor="tf-priority" className="sr-only">Priority</label>
      <NativeSelect id="tf-priority" className={sel} value={params.get("priority") ?? ""} onChange={(e) => set({ priority: e.target.value })}>
        <option value="">Any priority</option>
        {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </NativeSelect>
      <label htmlFor="tf-due" className="sr-only">Due</label>
      <NativeSelect id="tf-due" className={sel} value={params.get("due") ?? ""} onChange={(e) => set({ due: e.target.value })}>
        <option value="">Any due date</option><option value="overdue">Overdue</option><option value="today">Due today</option>
        <option value="soon">Next 7 days</option><option value="none">No due date</option>
      </NativeSelect>
      {(labels.data ?? []).length > 0 && (
        <>
          <label htmlFor="tf-label" className="sr-only">Label</label>
          <NativeSelect id="tf-label" className={sel} value={params.get("label") ?? ""} onChange={(e) => set({ label: e.target.value })}>
            <option value="">Any label</option>
            {labels.data!.map((l) => <option key={l.id} value={l.name}>#{l.name}</option>)}
          </NativeSelect>
        </>
      )}
      {canCreate && <Button size="sm" className="ml-auto" onClick={onNew}><Plus /> New task{projectId ? "" : ""}</Button>}
    </div>
  );
}

/** Board/list of tasks with URL-driven filters. Used by the Tasks page and the project "Tasks" tab. */
export function TasksView({ ws, projectId, showProject }: { ws: WorkspaceInfo; projectId?: string; showProject?: boolean }) {
  const { params } = useQueryState();
  const view = params.get("view") === "list" ? "list" : "board";
  const filters: TaskFilters = {
    status: params.get("status") || undefined, assignee: params.get("assignee") || undefined,
    priority: params.get("priority") || undefined, label: params.get("label") || undefined,
    q: params.get("q") || undefined, due: params.get("due") || undefined, project_id: projectId,
  };
  const perms = usePermissions(ws.id, projectId);
  const can = (c: string) => !!perms.data?.capabilities.includes(c);
  // Project guests have no workspace-level task.create; they create tasks from a project tab.
  const canCreate = can("task.create");
  const canEdit = can("task.update") || (!projectId && !perms.data?.workspace_role);
  const [open, setOpen] = React.useState(false);

  const boardKey = tk.list(ws.id, { ...filters, sort: "position" });
  const board = useQuery({ queryKey: boardKey, queryFn: () => tasksApi.all(ws.id, filters), enabled: view === "board" });
  const listKey = tk.list(ws.id, { ...filters, sort: "due", open: undefined });
  const list = useInfiniteQuery({
    queryKey: [...listKey, "pages"],
    queryFn: ({ pageParam }) => tasksApi.page(ws.id, { ...filters, sort: "due" }, pageParam, 50),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: view === "list",
  });
  const q = view === "board" ? board : list;
  const items = view === "board" ? board.data ?? [] : (list.data?.pages ?? []).flatMap((p) => p.items);
  const filtered = Object.entries(filters).some(([k, v]) => k !== "project_id" && v);

  return (
    <>
      <Toolbar ws={ws} projectId={projectId} view={view} onNew={() => setOpen(true)} canCreate={canCreate} />
      {q.isLoading ? <LoadingRows rows={6} /> : q.error ? <ErrorState error={q.error} retry={() => q.refetch()} /> : items.length === 0 && (filtered || view === "list") ? (
        <PicoEmpty title={filtered ? "No tasks match these filters" : "No tasks yet"} icon="check-square"
          description={filtered ? "Try clearing a filter." : canCreate ? "Capture the first thing that needs doing." : "Tasks will appear here when someone adds them."}
          action={!filtered && canCreate ? <Button onClick={() => setOpen(true)}><Plus /> New task</Button> : undefined} />
      ) : view === "board" ? (
        <Board ws={ws} tasks={items} listKey={boardKey} canEdit={canEdit} showProject={showProject} />
      ) : (
        <Card>
          <ul className="divide-y divide-[var(--border)]">
            {items.map((t) => <ListRow key={t.id} ws={ws} task={t} canEdit={canEdit} listKey={[...listKey, "pages"]} showProject={showProject} />)}
          </ul>
          {list.hasNextPage && (
            <div className="border-t border-[var(--border)] p-3 text-center">
              <Button variant="ghost" size="sm" onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage}>Load more</Button>
            </div>
          )}
        </Card>
      )}
      <NewTaskDialog ws={ws} open={open} onOpenChange={setOpen} projectId={projectId} />
      <TaskDrawer workspace={ws} />
    </>
  );
}
