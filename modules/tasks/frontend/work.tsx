"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Check, CheckCircle2, Clock, Hand, Pause, Play, RotateCcw } from "lucide-react";
import { Avatar, Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, Textarea, cn , DateInput } from "@aayama/ui";
import {
  ApiError, ErrorState, KiriEmpty, LoadingRows, newIdempotencyKey, toast, useMe, useModuleEnabled,
  type WorkspaceInfo,
} from "@aayama/sdk";
import {
  PRIORITY_LABEL, PRIORITY_TONE, STATUS_LABEL, STATUS_TONE, byDueThenPriority, formatDue, formatMinutes, isoDate,
  tasksApi, timeAgo, tk, type Activity, type Status, type Task, type TaskAction,
} from "./api";
import { DueBadge } from "./card";
import { useOpenTask } from "./url";

// --------------------------------------------------------------------------- actions
const ACTIONS: Record<TaskAction, { label: string; icon: React.ComponentType<{ className?: string }>; reason?: "required" | "optional" }> = {
  start: { label: "Start", icon: Play },
  pause: { label: "Pause", icon: Pause, reason: "optional" },
  block: { label: "Blocked", icon: Ban, reason: "required" },
  done: { label: "Done", icon: Check },
  reopen: { label: "Reopen", icon: RotateCcw },
};

/** Which work actions make sense from a status. */
export function actionsFor(status: Status): TaskAction[] {
  switch (status) {
    case "todo": return ["start", "done"];
    case "in_progress": return ["pause", "block", "done"];
    case "blocked": return ["start", "done"];
    case "done": return ["reopen"];
  }
}

export function useTaskActions(ws: WorkspaceInfo) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: tk.all(ws.id) });
  const act = useMutation({
    mutationFn: (v: { task: Task; action: TaskAction; reason?: string }) => tasksApi.action(ws.id, v.task.id, v.action, v.reason ?? ""),
    onSuccess: (t, v) => toast.success(v.action === "done" ? `Completed “${t.title}”` : `${ACTIONS[v.action].label}: “${t.title}”`),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't update the task"),
    onSettled: refresh,
  });
  const accept = useMutation({
    mutationFn: (task: Task) => tasksApi.accept(ws.id, task.id),
    onSuccess: (t) => toast.success(`Accepted “${t.title}”`),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't accept the task"),
    onSettled: refresh,
  });
  return { act, accept };
}

/** Asks for the reason of a Block / Pause. `optional` is used after a board drag to Blocked, which has
 *  already blocked the task: the reason can be skipped there. */
export function ReasonDialog({ action, open, onOpenChange, onSubmit, pending, optional }: {
  action: TaskAction | null; open: boolean; onOpenChange: (o: boolean) => void; onSubmit: (reason: string) => void; pending: boolean;
  optional?: boolean;
}) {
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) setReason(""); }, [open]);
  const required = !optional && (action ? ACTIONS[action].reason === "required" : false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={action === "block" ? "What's blocking it?" : "Pause this task"}
        description={action === "block"
          ? `${optional ? "Optional: " : ""}The reason is shared with the project owner and leads.`
          : "Optional: leave a note for the team."}>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!required || reason.trim()) onSubmit(reason.trim()); }}>
          <Field id="task-action-reason" label="Reason">
            <Textarea autoFocus rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={action === "block" ? "Waiting for API keys from the client" : "Switching to an urgent fix"} />
          </Field>
          <DialogFooter>
            {optional && <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Skip</Button>}
            <Button type="submit" loading={pending} disabled={(required || optional) && !reason.trim()}>
              {optional ? "Save reason" : action === "block" ? "Mark blocked" : "Pause"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Accept / Start / Pause / Block / Done buttons for one task. */
export function WorkActions({ ws, task, canEdit, compact }: {
  ws: WorkspaceInfo; task: Task; canEdit: boolean; compact?: boolean;
}) {
  const me = useMe();
  const { act, accept } = useTaskActions(ws);
  const [asking, setAsking] = React.useState<TaskAction | null>(null);
  const isAssignee = !!me.data && task.assignee?.id === me.data.user.id;
  const needsAccept = isAssignee && !task.accepted_at && task.status !== "done";
  const actions = canEdit ? actionsFor(task.status) : [];
  if (!needsAccept && !actions.length) return null;
  const run = (a: TaskAction) => (ACTIONS[a].reason ? setAsking(a) : act.mutate({ task, action: a }));
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Actions for ${task.title}`}>
      {needsAccept && (
        <Button size="sm" variant="secondary" onClick={() => accept.mutate(task)} loading={accept.isPending && accept.variables?.id === task.id}>
          <Hand /> Accept
        </Button>
      )}
      {actions.map((a) => {
        const { label, icon: I } = ACTIONS[a];
        const primary = a === "start" || (a === "done" && task.status === "in_progress");
        return (
          <Button key={a} size="sm" variant={primary ? "primary" : "ghost"} onClick={() => run(a)}
            loading={act.isPending && act.variables?.task.id === task.id && act.variables.action === a}
            aria-label={compact ? `${label} ${task.title}` : undefined}>
            <I />{compact && a !== "start" && a !== "done" ? <span className="sr-only">{label}</span> : label}
          </Button>
        );
      })}
      <ReasonDialog action={asking} open={!!asking} onOpenChange={(o) => !o && setAsking(null)} pending={act.isPending}
        onSubmit={(reason) => asking && act.mutate({ task, action: asking, reason }, { onSettled: () => setAsking(null) })} />
    </div>
  );
}

/** Top of the drawer: who assigned it, acceptance, start time, blocked reason, and the action buttons. */
export function WorkBar({ ws, task, canEdit }: { ws: WorkspaceInfo; task: Task; canEdit: boolean }) {
  return (
    <div className="grid min-w-0 gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
        <Badge className="shrink-0" tone={STATUS_TONE[task.status]}>{STATUS_LABEL[task.status]}</Badge>
        {task.assignee ? (
          <span className="inline-flex min-w-0 max-w-full items-center gap-1 [overflow-wrap:anywhere]">
            <Avatar name={task.assignee.display_name} src={task.assignee.avatar_url} size={16} />
            {task.assignee.display_name}
            {task.assigner && task.assigner.id !== task.assignee.id && <> · assigned by {task.assigner.display_name}</>}
          </span>
        ) : <span>Unassigned</span>}
        {task.assignee && (task.accepted_at
          ? <span className="inline-flex items-center gap-1"><CheckCircle2 className="size-3" aria-hidden />Accepted {timeAgo(task.accepted_at)}</span>
          : task.status !== "done" && <Badge tone="warning">Awaiting acceptance</Badge>)}
        {task.started_at && <span className="inline-flex items-center gap-1"><Play className="size-3" aria-hidden />Started {timeAgo(task.started_at)}</span>}
      </div>
      {task.status === "blocked" && task.blocked_reason && (
        <p className="text-sm [overflow-wrap:anywhere]"><span className="font-medium text-[var(--danger)]">Blocked:</span> {task.blocked_reason}</p>
      )}
      <WorkActions ws={ws} task={task} canEdit={canEdit} />
    </div>
  );
}

// --------------------------------------------------------------------------- time
/** Total time logged on the task (Worklogs module) with a one-click "Log time". */
export function TaskTime({ ws, task }: { ws: WorkspaceInfo; task: Task }) {
  const enabled = useModuleEnabled("worklogs", ws);
  const qc = useQueryClient();
  const total = useQuery({ queryKey: tk.taskTime(ws.id, task.id), queryFn: () => tasksApi.taskMinutes(ws.id, task.id), enabled });
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState({ minutes: "30", note: "", date: isoDate(new Date()) });
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const log = useMutation({
    mutationFn: () => tasksApi.logTime(ws.id, { task_id: task.id, minutes: Number(form.minutes), note: form.note, work_date: form.date }, idem),
    onSuccess: () => {
      toast.success(`Logged ${formatMinutes(Number(form.minutes))} on “${task.title}”`);
      setOpen(false);
      setIdem(newIdempotencyKey());
      setForm({ minutes: "30", note: "", date: isoDate(new Date()) });
      qc.invalidateQueries({ queryKey: ["workspace", ws.id, "worklogs"] });
      // the history entry arrives through the worklog.logged event a moment later
      setTimeout(() => qc.invalidateQueries({ queryKey: tk.activity(ws.id, task.id) }), 1500);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't log time"),
  });
  if (!enabled) return null;
  const minutes = Number(form.minutes);
  const valid = Number.isFinite(minutes) && minutes > 0 && minutes <= 1440;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Clock className="size-4 shrink-0 text-[var(--muted)]" aria-hidden />
      <span className="tabular-nums">
        {total.isLoading ? "…" : total.error ? "Time unavailable" : <><span className="font-medium">{formatMinutes(total.data ?? 0)}</span> logged</>}
      </span>
      <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setOpen(true)}>Log time</Button>
      <a className="text-xs text-[var(--muted)] hover:underline" href={`/w/${ws.slug}/time`}>Timesheet</a>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Log time" description={task.title}>
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (valid) log.mutate(); }}>
            <div className="grid grid-cols-2 gap-3">
              <Field id="lt-min" label="Minutes"><Input type="number" min={1} max={1440} step={5} required value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></Field>
              <Field id="lt-date" label="Date"><DateInput  required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
            </div>
            <div className="flex flex-wrap gap-1.5" aria-label="Quick durations">
              {[15, 30, 60, 120].map((m) => (
                <Button key={m} type="button" size="sm" variant={minutes === m ? "secondary" : "ghost"} onClick={() => setForm({ ...form, minutes: String(m) })}>{formatMinutes(m)}</Button>
              ))}
            </div>
            <Field id="lt-note" label="Note"><Input maxLength={2000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="What did you do?" /></Field>
            <DialogFooter><Button type="submit" loading={log.isPending} disabled={!valid}>Log {valid ? formatMinutes(minutes) : "time"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// --------------------------------------------------------------------------- history
function describe(a: Activity): React.ReactNode {
  const st = (v: string | null) => (v ? STATUS_LABEL[v as Status] ?? v : "—");
  switch (a.kind) {
    case "created": return "created the task";
    case "assigned": return a.to_value ? <>assigned it to <b>{a.to_value}</b>{a.from_value ? <> (was {a.from_value})</> : null}</> : <>unassigned {a.from_value ?? "it"}</>;
    case "accepted": return "accepted the task";
    case "status": return <>{String(a.data.verb ?? "changed status")} <span className="text-[var(--muted)]">· {st(a.from_value)} → {st(a.to_value)}</span></>;
    case "priority": return <>changed priority {PRIORITY_LABEL[a.from_value as Task["priority"]] ?? a.from_value} → <b>{PRIORITY_LABEL[a.to_value as Task["priority"]] ?? a.to_value}</b></>;
    case "due_date": return a.to_value ? <>set the due date to <b>{formatDue(a.to_value)}</b></> : "removed the due date";
    case "title": return <>renamed it to <b>{a.to_value}</b></>;
    case "milestone": return a.to_value ? <>moved it to milestone <b>{a.to_value}</b></> : "removed the milestone";
    case "comment": return "commented";
    case "time_logged": return <>logged <b>{formatMinutes(Number(a.data.minutes ?? a.to_value ?? 0))}</b></>;
    default: return a.kind;
  }
}

/** Who did what, when — status changes (with reasons), assignment, acceptance, comments and time logged. */
export function TaskHistory({ ws, taskId }: { ws: WorkspaceInfo; taskId: string }) {
  const q = useQuery({ queryKey: tk.activity(ws.id, taskId), queryFn: () => tasksApi.activity(ws.id, taskId) });
  if (q.isLoading) return <LoadingRows rows={3} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  if (!q.data?.length) return <p className="text-sm text-[var(--muted)]">No history yet.</p>;
  return (
    <ol className="relative grid gap-3 border-l border-[var(--border)] pl-4" aria-label="Task history">
      {q.data.map((a) => (
        <li key={a.id} className="relative min-w-0 text-sm">
          <span aria-hidden className={cn("absolute -left-[21px] top-1.5 size-2.5 rounded-full border-2 border-[var(--surface)]",
            a.kind === "status" && a.to_value === "done" ? "bg-[var(--success)]" : a.kind === "status" && a.to_value === "blocked" ? "bg-[var(--danger)]" : "bg-[var(--accent)]")} />
          <p className="[overflow-wrap:anywhere]">
            <span className="font-medium">{a.actor?.display_name ?? "System"}</span> {describe(a)}
            <time className="ml-1 whitespace-nowrap text-xs text-[var(--muted)]" dateTime={a.created_at} title={new Date(a.created_at).toLocaleString()}>{timeAgo(a.created_at)}</time>
          </p>
          {a.note && <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-[var(--muted)] [overflow-wrap:anywhere]">{a.note}</p>}
        </li>
      ))}
    </ol>
  );
}

// --------------------------------------------------------------------------- my tasks
/** The assignee's work queue: open tasks assigned to me, due first then priority, with Accept/Start/Done. */
export function MyTasks({ ws, projectId, canEdit }: { ws: WorkspaceInfo; projectId?: string; canEdit: boolean }) {
  const openTask = useOpenTask();
  const q = useQuery({
    queryKey: [...tk.mine(ws.id), projectId ?? null],
    queryFn: async () => (await tasksApi.all(ws.id, { assignee: "me", open: true, project_id: projectId, sort: "due" })).sort(byDueThenPriority),
  });
  if (q.isLoading) return <LoadingRows rows={5} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const items = q.data ?? [];
  if (!items.length) return <KiriEmpty icon="check-square" title="Nothing on your plate" description="Tasks assigned to you will show up here, soonest first." />;
  const groups: { key: string; label: string; items: Task[] }[] = [
    { key: "new", label: "New — accept to let them know you're on it", items: items.filter((t) => !t.accepted_at) },
    { key: "doing", label: "In progress", items: items.filter((t) => t.accepted_at && t.status === "in_progress") },
    { key: "blocked", label: "Blocked", items: items.filter((t) => t.accepted_at && t.status === "blocked") },
    { key: "next", label: "Up next", items: items.filter((t) => t.accepted_at && t.status === "todo") },
  ];
  return (
    <div className="grid gap-5">
      {groups.filter((g) => g.items.length).map((g) => (
        <section key={g.key} aria-label={g.label} className="grid gap-2">
          <h3 className="aay-section-title text-xs font-semibold uppercase tracking-wide text-[var(--muted)]"><span className="min-w-0 truncate" title={g.label}>{g.label}</span><span className="shrink-0 tabular-nums">· {g.items.length}</span></h3>
          <Card>
            <ul className="divide-y divide-[var(--border)]">
              {g.items.map((t) => (
                <li key={t.id} className="flex min-w-0 flex-col gap-2 px-4 py-3 transition-colors hover:bg-[var(--surface-2)] sm:flex-row sm:items-center">
                  <button type="button" onClick={() => openTask(t.id)}
                    className="grid min-w-0 flex-1 gap-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    <span className="truncate text-sm font-medium" title={t.title}>{t.title}</span>
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-[var(--muted)]">
                      {t.priority !== "medium" && <Badge tone={PRIORITY_TONE[t.priority]}>{PRIORITY_LABEL[t.priority]}</Badge>}
                      <DueBadge task={t} />
                      {t.project_name && <span className="min-w-0 max-w-full truncate" title={t.project_name}>{t.project_name}</span>}
                      {t.assigner && <span className="min-w-0 max-w-full truncate">· from {t.assigner.display_name}</span>}
                      {t.status === "blocked" && t.blocked_reason && <span className="min-w-0 max-w-full truncate text-[var(--danger)]" title={t.blocked_reason}>· {t.blocked_reason}</span>}
                    </span>
                  </button>
                  <WorkActions ws={ws} task={t} canEdit={canEdit} compact />
                </li>
              ))}
            </ul>
          </Card>
        </section>
      ))}
    </div>
  );
}
