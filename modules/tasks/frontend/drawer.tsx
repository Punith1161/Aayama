"use client";
import * as React from "react";
import Link from "next/link";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, X } from "lucide-react";
import { Badge, Button, Checkbox, Input, Label, NativeSelect, Skeleton, Textarea , DateInput } from "@aayama/ui";
import {
  ApiError, CommentThread, useModuleEnabled, EntityPicker, ErrorState, LinkedItemsPanel, toast, usePermission,
  type WorkspaceInfo,
} from "@aayama/sdk";
import {
  PRIORITY_LABEL, STATUSES, STATUS_TONE, commentsEndpoint, tasksApi, tk, type Subtask, type TaskDetail,
} from "./api";
import { useQueryState } from "./url";
import { TaskHistory, TaskTime, WorkBar } from "./work";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid min-w-0 gap-2 border-t border-[var(--border)] pt-4">
      <h3 className="aay-section-title text-sm font-semibold tabular-nums">{title}</h3>
      {children}
    </section>
  );
}

function Subtasks({ ws, task, canEdit }: { ws: WorkspaceInfo; task: TaskDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = tk.detail(ws.id, task.id);
  const [title, setTitle] = React.useState("");
  const patchCache = (fn: (s: Subtask[]) => Subtask[]) =>
    qc.setQueryData<{ data: TaskDetail; etag: string | null }>(key, (old) => old && { ...old, data: { ...old.data, subtasks: fn(old.data.subtasks) } });
  const toggle = useMutation({
    mutationFn: (s: Subtask) => tasksApi.updateSubtask(ws.id, task.id, s.id, { done: !s.done }),
    onMutate: async (s) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData(key);
      patchCache((list) => list.map((x) => (x.id === s.id ? { ...x, done: !s.done } : x)));
      return { prev };
    },
    onError: (_e, _s, ctx) => { qc.setQueryData(key, ctx?.prev); toast.error("Couldn't update the checklist"); },
    onSettled: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
  });
  const add = useMutation({
    mutationFn: () => tasksApi.addSubtask(ws.id, task.id, title.trim()),
    onSuccess: () => { setTitle(""); qc.invalidateQueries({ queryKey: tk.all(ws.id) }); },
  });
  const remove = useMutation({
    mutationFn: (id: string) => tasksApi.removeSubtask(ws.id, task.id, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
  });
  const done = task.subtasks.filter((s) => s.done).length;
  return (
    <Section title={`Checklist${task.subtasks.length ? ` · ${done}/${task.subtasks.length}` : ""}`}>
      <ul className="grid gap-1">
        {task.subtasks.map((s) => (
          <li key={s.id} className="group flex min-w-0 items-start gap-2">
            <Checkbox id={`sub-${s.id}`} className="mt-0.5" checked={s.done} disabled={!canEdit} onCheckedChange={() => toggle.mutate(s)} />
            <label htmlFor={`sub-${s.id}`} className={`min-w-0 flex-1 text-sm [overflow-wrap:anywhere] ${s.done ? "text-[var(--muted)] line-through" : ""}`}>{s.title}</label>
            {canEdit && (
              <button type="button" onClick={() => remove.mutate(s.id)} aria-label={`Delete ${s.title}`}
                className="shrink-0 rounded p-1 text-[var(--muted)] opacity-0 hover:bg-[var(--surface-2)] focus-visible:opacity-100 group-hover:opacity-100">
                <X className="size-3" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) add.mutate(); }}>
          <label htmlFor={`new-sub-${task.id}`} className="sr-only">New checklist item</label>
          <Input id={`new-sub-${task.id}`} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add an item…" maxLength={300} className="h-8" />
          <Button size="sm" variant="secondary" type="submit" disabled={!title.trim()} loading={add.isPending}><Plus /> Add</Button>
        </form>
      )}
    </Section>
  );
}

function Dependencies({ ws, task, canEdit }: { ws: WorkspaceInfo; task: TaskDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: (blocker: string) => tasksApi.addDependency(ws.id, task.id, blocker),
    onSuccess: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add dependency"),
  });
  const remove = useMutation({
    mutationFn: (blocker: string) => tasksApi.removeDependency(ws.id, task.id, blocker),
    onSuccess: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
  });
  const { set } = useQueryState();
  if (!canEdit && !task.blocked_by.length && !task.blocking.length) return null;
  return (
    <Section title="Dependencies">
      {task.blocked_by.length > 0 && (
        <div className="grid gap-1 text-sm">
          <span className="text-xs text-[var(--muted)]">Blocked by</span>
          {task.blocked_by.map((d) => (
            <span key={d.id} className="flex min-w-0 items-center gap-2">
              <button type="button" title={d.title} className="min-w-0 truncate text-left hover:underline" onClick={() => set({ task: d.id }, { push: true })}>{d.title}</button>
              <Badge className="shrink-0" tone={STATUS_TONE[d.status]}>{STATUSES.find((s) => s.key === d.status)?.label}</Badge>
              {canEdit && <button type="button" aria-label={`Remove dependency on ${d.title}`} className="shrink-0 rounded p-0.5 text-[var(--muted)] hover:bg-[var(--surface-2)]" onClick={() => remove.mutate(d.id)}><X className="size-3" /></button>}
            </span>
          ))}
        </div>
      )}
      {task.blocking.length > 0 && (
        <div className="grid min-w-0 gap-1 text-sm">
          <span className="text-xs text-[var(--muted)]">Blocking</span>
          {task.blocking.map((d) => (
            <button key={d.id} type="button" title={d.title} className="min-w-0 truncate text-left hover:underline" onClick={() => set({ task: d.id }, { push: true })}>{d.title}</button>
          ))}
        </div>
      )}
      {canEdit && (
        <EntityPicker workspace={ws} types={["task"]} exclude={[task.id, ...task.blocked_by.map((d) => d.id)]}
          onPick={(e) => add.mutate(e.id)} trigger={<Button variant="secondary" size="sm" className="justify-self-start"><Plus /> Blocked by…</Button>} />
      )}
    </Section>
  );
}

function Fields({ ws, task, etag, canEdit, canAssign }: { ws: WorkspaceInfo; task: TaskDetail; etag: string | null; canEdit: boolean; canAssign: boolean }) {
  const qc = useQueryClient();
  const [title, setTitle] = React.useState(task.title);
  const [description, setDescription] = React.useState(task.description);
  const [labels, setLabels] = React.useState(task.labels.map((l) => l.name).join(", "));
  React.useEffect(() => { setTitle(task.title); setDescription(task.description); setLabels(task.labels.map((l) => l.name).join(", ")); }, [task]);
  const assignees = useQuery({ queryKey: tk.assignees(ws.id, task.project_id), queryFn: () => tasksApi.assignees(ws.id, task.project_id), enabled: canAssign });
  const milestones = useQuery({
    queryKey: tk.milestones(ws.id, task.project_id ?? undefined),
    queryFn: () => tasksApi.milestones(ws.id, task.project_id ?? undefined),
    enabled: !!task.project_id && canEdit,
  });
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => tasksApi.update(ws.id, task.id, body, etag),
    onSuccess: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
    onError: (e) => {
      toast.error(e instanceof ApiError && e.status === 412 ? "Someone else changed this task — showing the latest version." : e instanceof ApiError ? e.message : "Couldn't save");
      qc.invalidateQueries({ queryKey: tk.detail(ws.id, task.id) });
    },
  });
  const id = (k: string) => `task-${task.id}-${k}`;
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <label htmlFor={id("title")} className="sr-only">Title</label>
        <Input id={id("title")} value={title} readOnly={!canEdit} maxLength={300} className="h-10 border-transparent px-1 text-lg font-semibold hover:border-[var(--border)]"
          onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== task.title && save.mutate({ title: title.trim() })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        {task.project_name && (
          <p className="truncate px-1 text-xs text-[var(--muted)]" title={[task.project_name, task.milestone_title].filter(Boolean).join(" · ")}>in <Link className="hover:underline" href={`/w/${ws.slug}/projects/${task.project_slug}`}>{task.project_name}</Link>
            {task.milestone_title && <> · {task.milestone_title}</>}</p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
        <div className="grid gap-1">
          <Label htmlFor={id("status")}>Status</Label>
          <NativeSelect id={id("status")} value={task.status} disabled={!canEdit} onChange={(e) => save.mutate({ status: e.target.value })}>
            {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </NativeSelect>
        </div>
        <div className="grid gap-1">
          <Label htmlFor={id("priority")}>Priority</Label>
          <NativeSelect id={id("priority")} value={task.priority} disabled={!canEdit} onChange={(e) => save.mutate({ priority: e.target.value })}>
            {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </NativeSelect>
        </div>
        <div className="grid gap-1">
          <Label htmlFor={id("due")}>Due date</Label>
          <DateInput id={id("due")}  value={task.due_date ?? ""} disabled={!canEdit} onChange={(e) => save.mutate({ due_date: e.target.value || null })} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={id("assignee")}>Assignee</Label>
          {canAssign ? (
            <NativeSelect id={id("assignee")} value={task.assignee?.id ?? ""} onChange={(e) => save.mutate({ assignee_id: e.target.value || null })}>
              <option value="">Unassigned</option>
              {task.assignee && !assignees.data?.some((a) => a.id === task.assignee!.id) && <option value={task.assignee.id}>{task.assignee.display_name}</option>}
              {(assignees.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.display_name}</option>)}
            </NativeSelect>
          ) : <p id={id("assignee")} className="h-9 truncate text-sm leading-9">{task.assignee?.display_name ?? "Unassigned"}</p>}
        </div>
        {task.project_id && (
          <div className="col-span-2 grid gap-1">
            <Label htmlFor={id("milestone")}>Milestone</Label>
            <NativeSelect id={id("milestone")} value={task.milestone_id ?? ""} disabled={!canEdit} onChange={(e) => save.mutate({ milestone_id: e.target.value || null })}>
              <option value="">No milestone</option>
              {task.milestone_id && !milestones.data?.some((m) => m.id === task.milestone_id) && <option value={task.milestone_id}>{task.milestone_title}</option>}
              {(milestones.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
            </NativeSelect>
          </div>
        )}
        <div className="col-span-2 grid gap-1">
          <Label htmlFor={id("labels")}>Labels</Label>
          <Input id={id("labels")} value={labels} readOnly={!canEdit} placeholder="design, urgent-fix" onChange={(e) => setLabels(e.target.value)}
            onBlur={() => {
              const names = labels.split(",").map((l) => l.trim()).filter(Boolean);
              if (names.join(",") !== task.labels.map((l) => l.name).join(",")) save.mutate({ labels: names });
            }} />
        </div>
      </div>
      <div className="grid gap-1">
        <Label htmlFor={id("desc")}>Description</Label>
        <Textarea id={id("desc")} rows={4} value={description} readOnly={!canEdit} placeholder={canEdit ? "Add details…" : "No description"}
          onChange={(e) => setDescription(e.target.value)} onBlur={() => description !== task.description && save.mutate({ description })} />
      </div>
    </div>
  );
}

export function TaskDrawer({ workspace: ws }: { workspace: WorkspaceInfo }) {
  const { params, set } = useQueryState();
  const taskId = params.get("task");
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: tk.detail(ws.id, taskId ?? ""),
    queryFn: () => tasksApi.get(ws.id, taskId!),
    enabled: !!taskId,
  });
  const task = q.data?.data;
  const canEdit = usePermission("task.update", { projectId: task?.project_id });
  const canAssign = usePermission("task.assign", { projectId: task?.project_id });
  const canDelete = usePermission("task.delete", { projectId: task?.project_id });
  const timeEnabled = useModuleEnabled("worklogs", ws);
  const del = useMutation({
    mutationFn: () => tasksApi.remove(ws.id, taskId!),
    onSuccess: () => { set({ task: null }); qc.invalidateQueries({ queryKey: tk.all(ws.id) }); toast.success("Task deleted"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete"),
  });
  React.useEffect(() => {
    if (!task) return;
    const prev = document.title;
    document.title = `${task.title} · ${ws.name}`;
    return () => { document.title = prev; };
  }, [task, ws.name]);
  return (
    <DialogPrimitive.Root open={!!taskId} onOpenChange={(o) => !o && set({ task: null })}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/30 motion-safe:animate-in motion-safe:fade-in" />
        <DialogPrimitive.Content
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-lg)] focus:outline-none motion-safe:transition-transform">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
            <DialogPrimitive.Title className="min-w-0 truncate text-sm font-medium text-[var(--muted)]">Task</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">Task details, work actions, checklist, time, comments and history</DialogPrimitive.Description>
            <div className="flex shrink-0 items-center gap-1">
              {task && canDelete && (
                <Button variant="ghost" size="icon-sm" aria-label="Delete task" onClick={() => confirm(`Delete “${task.title}”?`) && del.mutate()}><Trash2 /></Button>
              )}
              <DialogPrimitive.Close asChild><Button variant="ghost" size="icon-sm" aria-label="Close"><X /></Button></DialogPrimitive.Close>
            </div>
          </div>
          <div className="grid min-w-0 flex-1 content-start gap-5 overflow-y-auto overflow-x-hidden px-5 py-4">
            {q.isLoading ? (
              <div className="grid gap-3" aria-busy="true"><Skeleton className="h-8 w-3/4" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div>
            ) : q.error || !task ? (
              <ErrorState error={q.error} retry={q.refetch} />
            ) : (
              <>
                <WorkBar ws={ws} task={task} canEdit={canEdit} />
                <Fields ws={ws} task={task} etag={q.data!.etag} canEdit={canEdit} canAssign={canAssign} />
                {timeEnabled && <Section title="Time"><TaskTime ws={ws} task={task} /></Section>}
                <Subtasks ws={ws} task={task} canEdit={canEdit} />
                <Dependencies ws={ws} task={task} canEdit={canEdit} />
                <div className="border-t border-[var(--border)] pt-4"><LinkedItemsPanel workspace={ws} entity={{ type: "task", id: task.id }} canEdit={canEdit} /></div>
                <Section title="Comments">
                  <CommentThread queryKey={tk.comments(ws.id, task.id)} endpoint={commentsEndpoint(ws.id, task.id)} canComment={canEdit} />
                </Section>
                <Section title="History"><TaskHistory ws={ws} taskId={task.id} /></Section>
              </>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
