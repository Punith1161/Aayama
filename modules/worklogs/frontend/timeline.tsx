"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, OctagonAlert, PauseCircle, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Avatar, Badge, Button, Card, Checkbox, DateInput, Dialog, DialogContent, DialogFooter, Field, Input, Label,
  NativeSelect, Textarea, cn, type BadgeTone,
} from "@aayama/ui";
import {
  ApiError, ErrorState, KiriEmpty, LoadingRows, newIdempotencyKey, toast, useMe, usePermission,
  type ProjectTabProps, type WorkspaceInfo,
} from "@aayama/sdk";
import {
  BLOCKER_CATEGORIES, addDays, bk, blockersApi, diaryApi, dk, fmtMinutes, isoDate, parseIso, wk, worklogsApi,
  type Blocker, type BlockerCategory, type DiaryEntry, type Worklog,
} from "./api";

const MAX_DAYS = 400;
const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const longDate = (iso: string) => parseIso(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short", year: "numeric" });
const catLabel = (c: BlockerCategory) => BLOCKER_CATEGORIES.find((x) => x.value === c)?.label ?? c;
const catTone: Record<BlockerCategory, BadgeTone> = { client: "warning", internal: "accent", vendor: "highlight", technical: "danger", other: "neutral" };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const dayDiff = (a: string, b: string) => Math.round((parseIso(b).getTime() - parseIso(a).getTime()) / 86_400_000);

// --- Blocker dialog ------------------------------------------------------------------------------

function BlockerDialog({ ws, projectId, open, onOpenChange, editing }: {
  ws: WorkspaceInfo; projectId: string; open: boolean; onOpenChange: (o: boolean) => void; editing?: Blocker | null;
}) {
  const qc = useQueryClient();
  const seed = React.useCallback(() => ({
    title: editing?.title ?? "", category: (editing?.category ?? "client") as BlockerCategory,
    details: editing?.details ?? "", started_on: editing?.started_on ?? isoDate(new Date()),
    resolved_on: editing?.resolved_on ?? "", pauses_work: editing?.pauses_work ?? true,
  }), [editing]);
  const [f, setF] = React.useState(seed);
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  React.useEffect(() => { if (open) { setF(seed()); setIdem(newIdempotencyKey()); } }, [open, seed]);
  const badRange = !!f.resolved_on && f.resolved_on < f.started_on;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: f.title, category: f.category, details: f.details || null, started_on: f.started_on,
        resolved_on: f.resolved_on || null, pauses_work: f.pauses_work,
      };
      return editing ? blockersApi.update(ws.id, editing.id, body) : blockersApi.create(ws.id, { ...body, project_id: projectId }, idem);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: bk.all(ws.id) });
      onOpenChange(false);
      toast.success(editing ? "Blocker updated" : "Blocker recorded");
    },
    onError: (e) => toast.error(errMsg(e, "Couldn't save the blocker")),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={editing ? "Edit blocker" : "Record a blocker"}
        description="Anything that stops or slows the project, like waiting on the client for data. Its days show on the timeline.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!badRange && f.title.trim()) save.mutate(); }}>
          <Field id="bl-title" label="What is blocking the project?">
            <Input autoFocus required maxLength={200} value={f.title} placeholder="e.g. Client hasn't shared the product data"
              onChange={(e) => setF({ ...f, title: e.target.value })} />
          </Field>
          <Field id="bl-cat" label="Waiting on">
            <NativeSelect value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as BlockerCategory })}>
              {BLOCKER_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </NativeSelect>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id="bl-start" label="Blocked since"><DateInput required value={f.started_on} onChange={(e) => setF({ ...f, started_on: e.target.value })} /></Field>
            <Field id="bl-end" label="Resolved on" hint="Leave empty while still open" error={badRange ? "Before the start date" : undefined}>
              <DateInput min={f.started_on} value={f.resolved_on} onChange={(e) => setF({ ...f, resolved_on: e.target.value })} />
            </Field>
          </div>
          <Field id="bl-details" label="Details"><Textarea rows={3} maxLength={5000} value={f.details} placeholder="What was asked, who was contacted, what happens next…"
            onChange={(e) => setF({ ...f, details: e.target.value })} /></Field>
          <div className="flex items-center gap-2">
            <Checkbox id="bl-pause" checked={f.pauses_work} onCheckedChange={(v) => setF({ ...f, pauses_work: v === true })} />
            <Label htmlFor="bl-pause">Work is paused while this is open</Label>
          </div>
          <DialogFooter><Button type="submit" loading={save.isPending} disabled={!f.title.trim() || badRange}>{editing ? "Save" : "Record blocker"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Open blockers -------------------------------------------------------------------------------

function BlockerRow({ ws, b, canManage, onEdit }: { ws: WorkspaceInfo; b: Blocker; canManage: boolean; onEdit: (b: Blocker) => void }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: bk.all(ws.id) });
  const resolve = useMutation({
    mutationFn: () => blockersApi.update(ws.id, b.id, { resolved_on: isoDate(new Date()) < b.started_on ? b.started_on : isoDate(new Date()) }),
    onSuccess: () => { refresh(); toast.success("Marked as resolved"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't resolve the blocker")),
  });
  const reopen = useMutation({
    mutationFn: () => blockersApi.update(ws.id, b.id, { resolved_on: null }),
    onSuccess: refresh, onError: (e) => toast.error(errMsg(e, "Couldn't re-open the blocker")),
  });
  const remove = useMutation({
    mutationFn: () => blockersApi.remove(ws.id, b.id),
    onSuccess: () => { refresh(); toast.success("Blocker deleted"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't delete the blocker")),
  });
  const open = b.status === "open";
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-3 sm:px-4">
      <OctagonAlert className={cn("mt-0.5 size-4 shrink-0", open ? "text-[var(--danger)]" : "text-[var(--muted)]")} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{b.title}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--muted)]">
          <Badge tone={catTone[b.category]}>{catLabel(b.category)}</Badge>
          <span>{open ? `since ${longDate(b.started_on)}` : `${longDate(b.started_on)} → ${longDate(b.resolved_on!)}`}</span>
          <span className={cn("font-medium", open && "text-[var(--danger)]")}>{plural(b.days, "day")}{open ? " and counting" : ""}</span>
          {!b.pauses_work && <span>· work continued</span>}
        </p>
        {b.details && <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--fg-2)] [overflow-wrap:anywhere]">{b.details}</p>}
      </div>
      {canManage && (
        <div className="flex shrink-0 items-center gap-1">
          {open
            ? <Button size="sm" variant="secondary" onClick={() => resolve.mutate()} loading={resolve.isPending}><CheckCircle2 /> Resolve</Button>
            : <Button size="sm" variant="ghost" onClick={() => reopen.mutate()} loading={reopen.isPending}>Re-open</Button>}
          <Button size="icon" variant="ghost" aria-label="Edit blocker" onClick={() => onEdit(b)}><Pencil /></Button>
          <Button size="icon" variant="ghost" aria-label="Delete blocker" loading={remove.isPending}
            onClick={() => { if (window.confirm("Delete this blocker?")) remove.mutate(); }}><Trash2 /></Button>
        </div>
      )}
    </li>
  );
}

// --- Day-by-day timeline -------------------------------------------------------------------------

interface DayData { date: string; entries: DiaryEntry[]; logs: Worklog[]; raised: Blocker[]; resolved: Blocker[]; paused: Blocker[] }

function buildDays(entries: DiaryEntry[], logs: Worklog[], blockers: Blocker[], today: string): DayData[] {
  const map = new Map<string, DayData>();
  const day = (d: string) => {
    let x = map.get(d);
    if (!x) map.set(d, (x = { date: d, entries: [], logs: [], raised: [], resolved: [], paused: [] }));
    return x;
  };
  for (const e of entries) day(e.log_date).entries.push(e);
  for (const l of logs) day(l.work_date).logs.push(l);
  for (const b of blockers) {
    day(b.started_on).raised.push(b);
    if (b.resolved_on) day(b.resolved_on).resolved.push(b);
    if (b.pauses_work) {
      const end = b.resolved_on ?? today;
      for (let d = parseIso(b.started_on), n = 0; isoDate(d) <= end && n < MAX_DAYS; d = addDays(d, 1), n++) day(isoDate(d)).paused.push(b);
    }
  }
  return [...map.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

function DayCard({ d, startDate, today }: { d: DayData; startDate: string | null; today: string }) {
  const minutes = d.entries.reduce((s, e) => s + (e.minutes ?? 0), 0) + d.logs.reduce((s, l) => s + l.minutes, 0);
  const paused = d.paused.length > 0;
  const quiet = d.entries.length === 0 && d.logs.length === 0;
  const projectDay = startDate && d.date >= startDate ? dayDiff(startDate, d.date) + 1 : null;
  return (
    <li className={cn("rounded-[var(--radius-lg)] border bg-[var(--surface)] shadow-[var(--shadow-xs)]", paused ? "border-[var(--danger)]/40" : "border-[var(--border)]")}>
      <div className={cn("flex flex-wrap items-center gap-2 rounded-t-[var(--radius-lg)] px-3 py-2 sm:px-4", paused && "bg-[var(--danger-soft)]")}>
        <h3 className="text-sm font-semibold">{d.date === today ? "Today" : longDate(d.date)}</h3>
        {projectDay && <span className="text-xs text-[var(--muted)]">Day {projectDay}</span>}
        {paused && <Badge tone="danger"><PauseCircle className="size-3" /> Work paused</Badge>}
        {minutes > 0 && <span className="ml-auto text-xs tabular-nums text-[var(--muted)]">{fmtMinutes(minutes)}</span>}
      </div>
      <ul className="grid gap-2 px-3 py-3 text-sm sm:px-4">
        {d.raised.map((b) => (
          <li key={`r${b.id}`} className="flex items-start gap-2">
            <OctagonAlert className="mt-0.5 size-4 shrink-0 text-[var(--danger)]" aria-hidden />
            <span className="[overflow-wrap:anywhere]"><strong className="font-medium">Blocker raised:</strong> {b.title} <Badge tone={catTone[b.category]} className="ml-1 align-middle">{catLabel(b.category)}</Badge></span>
          </li>
        ))}
        {d.resolved.map((b) => (
          <li key={`s${b.id}`} className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--success)]" aria-hidden />
            <span className="[overflow-wrap:anywhere]"><strong className="font-medium">Blocker resolved:</strong> {b.title} · lasted {plural(b.days, "day")}</span>
          </li>
        ))}
        {d.paused.filter((b) => b.started_on !== d.date && b.resolved_on !== d.date).map((b) => (
          <li key={`p${b.id}`} className="flex items-start gap-2 text-[var(--muted)]">
            <PauseCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="[overflow-wrap:anywhere]">Paused — {b.title} (day {dayDiff(b.started_on, d.date) + 1})</span>
          </li>
        ))}
        {d.entries.map((e) => (
          <li key={e.id} className="flex items-start gap-2">
            <Avatar name={e.user.display_name} src={e.user.avatar_url} size={20} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="font-medium">{e.user.display_name}</span> {e.body}</p>
              {(e.task_title || e.minutes) && <p className="text-xs text-[var(--muted)]">{[e.task_title, e.minutes ? fmtMinutes(e.minutes) : null].filter(Boolean).join(" · ")}</p>}
            </div>
          </li>
        ))}
        {d.logs.map((l) => (
          <li key={l.id} className="flex items-start gap-2 text-[var(--fg-2)]">
            <Avatar name={l.user.display_name} src={l.user.avatar_url} size={20} className="mt-0.5 shrink-0" />
            <span className="[overflow-wrap:anywhere]"><span className="font-medium">{l.user.display_name}</span> logged {fmtMinutes(l.minutes)}{l.task_title ? ` on ${l.task_title}` : ""}{l.note ? ` — ${l.note}` : ""}</span>
          </li>
        ))}
        {quiet && !paused && d.raised.length === 0 && d.resolved.length === 0 && <li className="text-[var(--muted)]">No activity recorded.</li>}
      </ul>
    </li>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "danger" }) {
  return (
    <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 shadow-[var(--shadow-xs)]">
      <p className="text-xs text-[var(--muted)]">{label}</p>
      <p className={cn("mt-0.5 text-xl font-semibold tabular-nums", tone === "danger" && "text-[var(--danger)]")}>{value}</p>
    </div>
  );
}

export function ProjectTimeline({ workspace: ws, project }: ProjectTabProps) {
  const { data: me } = useMe();
  const canWrite = usePermission("worklog.create", { projectId: project.id });
  const isLead = usePermission("worklog.update", { projectId: project.id });
  const [today] = React.useState(() => isoDate(new Date()));
  const [dialog, setDialog] = React.useState<{ open: boolean; editing: Blocker | null }>({ open: false, editing: null });
  const bq = useQuery({ queryKey: bk.list(ws.id, project.id), queryFn: () => blockersApi.list(ws.id, project.id) });
  const dq = useQuery({ queryKey: dk.list(ws.id, { project_id: project.id, user: "all" }), queryFn: () => diaryApi.list(ws.id, { project_id: project.id, user: "all" }) });
  const lq = useQuery({ queryKey: wk.list(ws.id, { project_id: project.id, user: "all" }), queryFn: () => worklogsApi.list(ws.id, { project_id: project.id, user: "all" }) });
  const blockers = React.useMemo(() => bq.data?.items ?? [], [bq.data]);
  const summary = bq.data?.summary;
  const days = React.useMemo(() => buildDays(dq.data ?? [], lq.data?.items ?? [], blockers, today), [dq.data, lq.data, blockers, today]);
  const activeDays = React.useMemo(() => new Set([...(dq.data ?? []).map((e) => e.log_date), ...(lq.data?.items ?? []).map((l) => l.work_date)]).size, [dq.data, lq.data]);
  const canManage = (b: Blocker) => isLead || b.raised_by.id === me?.user.id;
  const open = blockers.filter((b) => b.status === "open");
  const resolved = blockers.filter((b) => b.status === "resolved");
  const error = bq.error ?? dq.error ?? lq.error;
  const loading = bq.isLoading || dq.isLoading || lq.isLoading;

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-[var(--muted)]">
          What happened on this project, day by day, including the days it was stuck waiting.
        </p>
        {canWrite && <Button onClick={() => setDialog({ open: true, editing: null })}><Plus /> Record blocker</Button>}
      </div>

      {error ? <ErrorState error={error} retry={() => { bq.refetch(); dq.refetch(); lq.refetch(); }} /> : loading ? <LoadingRows rows={5} /> : (
        <>
          {summary && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Open blockers" value={String(summary.open)} tone={summary.open > 0 ? "danger" : undefined} />
              <Stat label="Days paused" value={String(summary.paused_days)} />
              <Stat label="Longest blocker" value={summary.longest_days ? plural(summary.longest_days, "day") : "—"} />
              <Stat label="Days with activity" value={String(activeDays)} />
            </div>
          )}

          {open.length > 0 && (
            <Card className="border-[var(--danger)]/40">
              <div className="border-b border-[var(--border)] px-4 py-2.5 text-sm font-semibold text-[var(--danger)]">Blocked right now</div>
              <ul className="divide-y divide-[var(--border)]">
                {open.map((b) => <BlockerRow key={b.id} ws={ws} b={b} canManage={canManage(b)} onEdit={(x) => setDialog({ open: true, editing: x })} />)}
              </ul>
            </Card>
          )}

          {days.length === 0 ? (
            <KiriEmpty icon="activity" title="Nothing on the timeline yet"
              description="Work log entries, logged time and blockers for this project appear here, day by day." />
          ) : (
            <ol className="grid gap-3">
              {days.map((d, i) => {
                const next = days[i + 1];
                const gap = next ? dayDiff(next.date, d.date) - 1 : 0;
                return (
                  <React.Fragment key={d.date}>
                    <DayCard d={d} startDate={project.start_date} today={today} />
                    {gap > 0 && <li className="text-center text-xs text-[var(--muted)]" aria-hidden>· {plural(gap, "quiet day")} ·</li>}
                  </React.Fragment>
                );
              })}
            </ol>
          )}

          {resolved.length > 0 && (
            <Card>
              <div className="border-b border-[var(--border)] px-4 py-2.5 text-sm font-semibold">Resolved blockers</div>
              <ul className="divide-y divide-[var(--border)]">
                {resolved.map((b) => <BlockerRow key={b.id} ws={ws} b={b} canManage={canManage(b)} onEdit={(x) => setDialog({ open: true, editing: x })} />)}
              </ul>
            </Card>
          )}
        </>
      )}
      <BlockerDialog ws={ws} projectId={project.id} open={dialog.open} editing={dialog.editing}
        onOpenChange={(o) => setDialog((s) => ({ ...s, open: o }))} />
    </div>
  );
}
