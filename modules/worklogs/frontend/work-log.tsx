"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Pencil, Timer as TimerIcon, Trash2 } from "lucide-react";
import { Avatar, Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Kbd, cn } from "@aayama/ui";
import {
  ApiError, ErrorState, KiriEmpty, LoadingRows, PageHeader, newIdempotencyKey, toast, useMe, usePermission,
  type ModulePageProps, type ProjectTabProps, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { addDays, diaryApi, dk, fmtMinutes, isoDate, parseDuration, parseIso, weekStart, type DiaryEntry } from "./api";
import { TargetPicker, type Target } from "./log-dialog";

const QUICK_TIMES = ["15m", "30m", "1h", "2h"];
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

const longDate = (iso: string) =>
  parseIso(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortDate = (iso: string) =>
  parseIso(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const timeOf = (ts: string) => new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function targetOf(e: DiaryEntry): Target | null {
  if (e.task_id) return { type: "task", id: e.task_id, title: e.task_title ?? "Task" };
  if (e.project_id) return { type: "project", id: e.project_id, title: e.project_name ?? "Project" };
  return null;
}

function isTyping(el: EventTarget | null) {
  const t = el as HTMLElement | null;
  return !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
}

// --- Composer ------------------------------------------------------------------------------------

/** Add or edit an entry: what you did, optional time and task/project. Ctrl/Cmd+Enter saves. */
export function EntryComposer({ ws, date, entry, projectTarget, compact, onDone, textareaRef }: {
  ws: WorkspaceInfo; date: string; entry?: DiaryEntry; projectTarget?: Target; compact?: boolean;
  onDone?: () => void; textareaRef?: React.Ref<HTMLTextAreaElement>;
}) {
  const qc = useQueryClient();
  const [body, setBody] = React.useState(entry?.body ?? "");
  const [time, setTime] = React.useState(entry?.minutes ? fmtMinutes(entry.minutes).replace(" ", "") : "");
  const [target, setTarget] = React.useState<Target | null>(entry ? targetOf(entry) : projectTarget ?? null);
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const minutes = time.trim() ? parseDuration(time) : null;
  const timeError = time.trim() !== "" && (minutes === null || minutes < 1 || minutes > 1440);
  const id = React.useId();

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        body: body.trim(), minutes,
        task_id: target?.type === "task" ? target.id : null,
        project_id: target?.type === "project" ? target.id : null,
      };
      return entry ? diaryApi.update(ws.id, entry.id, payload) : diaryApi.create(ws.id, { ...payload, log_date: date }, idem);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: dk.all(ws.id) });
      if (!entry) {
        setBody("");
        setTime("");
        setTarget(projectTarget ?? null);
        setIdem(newIdempotencyKey());
        toast.success("Added to your work log");
      }
      onDone?.();
    },
    onError: (e) => toast.error(errMsg(e, "Couldn't save the entry")),
  });
  const canSave = body.trim().length > 0 && !timeError && !save.isPending;
  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (canSave) save.mutate();
  };

  return (
    <form onSubmit={submit} aria-label={entry ? "Edit entry" : "New work log entry"}
      className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] transition-[border-color,box-shadow] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--ring-soft)] motion-reduce:transition-none">
      <label htmlFor={`${id}-body`} className="sr-only">What did you work on?</label>
      <textarea id={`${id}-body`} ref={textareaRef} value={body} onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
          if (e.key === "Escape" && entry && onDone) { e.preventDefault(); onDone(); }
        }}
        placeholder={compact ? "What did you work on?" : "What did you work on? (Ctrl+Enter to add)"}
        maxLength={10000} rows={compact ? 2 : 3} autoFocus={!!entry}
        className="block w-full resize-y bg-transparent px-3 pb-1 pt-2.5 text-sm leading-6 text-[var(--fg)] outline-none placeholder:text-[var(--muted)]" />
      <div className="flex flex-wrap items-center gap-1.5 px-2 pb-2 pt-1">
        {!compact && QUICK_TIMES.map((v) => (
          <button key={v} type="button" aria-pressed={time === v} onClick={() => setTime(time === v ? "" : v)}
            className={cn("h-7 rounded-full border px-2.5 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] motion-reduce:transition-none",
              time === v ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                : "border-[var(--border)] text-[var(--fg-2)] hover:border-[var(--border-strong)] hover:text-[var(--fg)]")}>
            {v}
          </button>
        ))}
        <label htmlFor={`${id}-time`} className="sr-only">Time spent, for example 1h30 or 45m (optional)</label>
        <Input id={`${id}-time`} value={time} onChange={(e) => setTime(e.target.value)} placeholder={compact ? "Time" : "Other time"}
          aria-invalid={timeError || undefined} inputMode="decimal"
          className={cn("h-7 w-24 rounded-full px-2.5 text-xs", timeError && "border-[var(--danger)]")} />
        {!compact && <TargetPicker ws={ws} value={target} onChange={setTarget} fixedProject={!!projectTarget && target?.id === projectTarget.id && !entry} />}
        <span className="flex-1" />
        {timeError && <span className="text-xs text-[var(--danger)]" role="alert">Use 45m, 1h30 or 1:15 (max 24h)</span>}
        {entry && onDone && <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>}
        <Button type="submit" size="sm" loading={save.isPending} disabled={!canSave}>{entry ? "Save" : "Add"}</Button>
      </div>
    </form>
  );
}

// --- Entry list ----------------------------------------------------------------------------------

function EntryMeta({ e, showAuthor }: { e: DiaryEntry; showAuthor?: boolean }) {
  if (!showAuthor && !e.minutes && !e.project_name && !e.task_title) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[var(--muted)]">
      {showAuthor && <span className="inline-flex min-w-0 max-w-full items-center gap-1"><Avatar name={e.user.display_name} src={e.user.avatar_url} size={16} /><span className="min-w-0 truncate">{e.user.display_name}</span></span>}
      {e.minutes ? <Badge className="tabular-nums">{fmtMinutes(e.minutes)}</Badge> : null}
      {e.task_title ? <Badge tone="accent">{e.task_title}</Badge> : e.project_name ? <Badge tone="accent">{e.project_name}</Badge> : null}
    </p>
  );
}

function EntryList({ ws, entries, meId, showAuthor, showDate }: {
  ws: WorkspaceInfo; entries: DiaryEntry[]; meId?: string; showAuthor?: boolean; showDate?: boolean;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = React.useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => diaryApi.remove(ws.id, id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: dk.all(ws.id) }); toast.success("Entry deleted"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't delete the entry")),
  });
  return (
    <ol className="grid gap-1" aria-label="Entries">
      {entries.map((e) => {
        const mine = e.user.id === meId;
        return (
          <li key={e.id} className="group flex gap-3 rounded-[var(--radius-md)] px-2 py-2 hover:bg-[var(--surface-2)]">
            <span className="w-12 shrink-0 pt-0.5 text-right text-xs tabular-nums text-[var(--muted)]">{showDate ? parseIso(e.log_date).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : timeOf(e.created_at)}</span>
            <span className="mt-2 size-2 shrink-0 rounded-full bg-[var(--accent)]" aria-hidden />
            <div className="min-w-0 flex-1">
              {editing === e.id ? (
                <EntryComposer ws={ws} date={e.log_date} entry={e} onDone={() => setEditing(null)} />
              ) : (
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="whitespace-pre-wrap text-sm leading-6 text-[var(--fg)] [overflow-wrap:anywhere]">{e.body}</p>
                    <EntryMeta e={e} showAuthor={showAuthor} />
                  </div>
                  {mine && (
                    <div className="flex shrink-0 gap-0.5 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                      <Button variant="ghost" size="icon-sm" aria-label="Edit entry" onClick={() => setEditing(e.id)}><Pencil /></Button>
                      <Button variant="ghost" size="icon-sm" aria-label="Delete entry" disabled={remove.isPending}
                        onClick={() => confirm("Delete this work log entry?") && remove.mutate(e.id)}><Trash2 /></Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// --- Calendar ------------------------------------------------------------------------------------

function heat(entries: number, minutes: number) {
  const score = entries + minutes / 120;
  return score >= 4 ? 3 : score >= 2 ? 2 : 1;
}
const HEAT_PCT = { 1: 14, 2: 26, 3: 40 } as const;

function MonthCalendar({ month, selected, today, days, onSelect }: {
  month: Date; selected: string; today: string; days: Map<string, { entries: number; minutes: number }>;
  onSelect: (iso: string, focus?: boolean) => void;
}) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const gridStart = weekStart(first);
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const weeks = Math.ceil(((last.getTime() - gridStart.getTime()) / 86_400_000 + 1) / 7);
  const cells = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i));
  const weekdays = Array.from({ length: 7 }, (_, i) => addDays(gridStart, i).toLocaleDateString(undefined, { weekday: "narrow" }));
  const fullWeekdays = Array.from({ length: 7 }, (_, i) => addDays(gridStart, i).toLocaleDateString(undefined, { weekday: "long" }));
  const refs = React.useRef(new Map<string, HTMLButtonElement>());
  const focusNext = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (focusNext.current) { refs.current.get(focusNext.current)?.focus(); focusNext.current = null; }
  });

  const onKey = (e: React.KeyboardEvent) => {
    const d = parseIso(selected);
    let next: Date | null = null;
    if (e.key === "ArrowLeft") next = addDays(d, -1);
    else if (e.key === "ArrowRight") next = addDays(d, 1);
    else if (e.key === "ArrowUp") next = addDays(d, -7);
    else if (e.key === "ArrowDown") next = addDays(d, 7);
    else if (e.key === "Home") next = weekStart(d);
    else if (e.key === "End") next = addDays(weekStart(d), 6);
    else if (e.key === "PageUp") next = new Date(d.getFullYear(), d.getMonth() - 1, Math.min(d.getDate(), 28));
    else if (e.key === "PageDown") next = new Date(d.getFullYear(), d.getMonth() + 1, Math.min(d.getDate(), 28));
    if (!next) return;
    e.preventDefault();
    focusNext.current = isoDate(next);
    onSelect(isoDate(next), true);
  };

  return (
    <div role="grid" aria-label={month.toLocaleDateString(undefined, { month: "long", year: "numeric" })} onKeyDown={onKey}>
      <div role="row" className="grid grid-cols-7 gap-1 pb-1">
        {weekdays.map((w, i) => (
          <span key={i} role="columnheader" aria-label={fullWeekdays[i]} className="text-center text-[11px] font-medium text-[var(--muted)]">{w}</span>
        ))}
      </div>
      {Array.from({ length: weeks }, (_, w) => (
        <div key={w} role="row" className="grid grid-cols-7 gap-1 pb-1">
          {cells.slice(w * 7, w * 7 + 7).map((d) => {
            const iso = isoDate(d);
            const inMonth = d.getMonth() === month.getMonth();
            const info = days.get(iso);
            const isSel = iso === selected;
            const level = info ? heat(info.entries, info.minutes) : 0;
            const label = `${d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}${info ? `, ${info.entries} entr${info.entries === 1 ? "y" : "ies"}${info.minutes ? `, ${fmtMinutes(info.minutes)}` : ""}` : ", no entries"}${iso === today ? ", today" : ""}`;
            return (
              <div key={iso} role="gridcell" aria-selected={isSel}>
                <button type="button" ref={(el) => { if (el) refs.current.set(iso, el); else refs.current.delete(iso); }}
                  tabIndex={isSel ? 0 : -1} aria-label={label} aria-current={iso === today ? "date" : undefined}
                  onClick={() => onSelect(iso)}
                  style={!isSel && level ? { background: `color-mix(in oklab, var(--accent) ${HEAT_PCT[level as 1 | 2 | 3]}%, transparent)` } : undefined}
                  className={cn(
                    "relative flex aspect-square w-full flex-col items-center justify-center rounded-[var(--radius-md)] text-sm tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] motion-reduce:transition-none",
                    isSel ? "bg-[var(--accent)] font-semibold text-[var(--accent-fg)]"
                      : level ? "font-medium text-[var(--fg)] hover:brightness-95" : "text-[var(--fg-2)] hover:bg-[var(--surface-2)]",
                    !inMonth && !isSel && "opacity-40",
                    iso === today && !isSel && "ring-1 ring-[var(--accent)]",
                  )}>
                  {d.getDate()}
                  {info && (
                    <span className="absolute bottom-1 flex gap-0.5" aria-hidden>
                      {Array.from({ length: Math.min(info.entries, 3) }, (_, i) => (
                        <span key={i} className={cn("size-1 rounded-full", isSel ? "bg-[var(--accent-fg)]" : "bg-[var(--accent-strong)]")} />
                      ))}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// --- Page ----------------------------------------------------------------------------------------

export function WorkLogPage({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [today] = React.useState(() => isoDate(new Date()));
  const dayParam = searchParams.get("day");
  const [selected, setSelected] = React.useState(() => (dayParam && ISO_RE.test(dayParam) ? dayParam : today));
  const [month, setMonth] = React.useState(() => { const d = parseIso(selected); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const canWrite = usePermission("worklog.create");
  const composerRef = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => { document.title = `Work log · ${ws.name}`; }, [ws.name]);

  const select = React.useCallback((iso: string) => {
    setSelected(iso);
    const d = parseIso(iso);
    setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    router.replace(`${pathname}?day=${iso}`, { scroll: false });
  }, [pathname, router]);
  const moveDay = React.useCallback((n: number) => select(isoDate(addDays(parseIso(selected), n))), [select, selected]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "[") { e.preventDefault(); moveDay(-1); }
      else if (e.key === "]") { e.preventDefault(); moveDay(1); }
      else if (e.key === "t") { e.preventDefault(); select(today); }
      else if (e.key === "n" && canWrite) { e.preventDefault(); composerRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moveDay, select, today, canWrite]);

  const from = isoDate(month);
  const to = isoDate(new Date(month.getFullYear(), month.getMonth() + 1, 0));
  const sq = { user: "me", from, to };
  const summary = useQuery({ queryKey: dk.summary(ws.id, sq), queryFn: () => diaryApi.summary(ws.id, sq) });
  const days = React.useMemo(() => new Map((summary.data?.days ?? []).map((d) => [d.date, d])), [summary.data]);
  const shiftMonth = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));

  return (
    <>
      <PageHeader title="Work log" icon="clipboard"
        description="A diary of what you worked on each day. Private to you unless you link an entry to a project."
        actions={<Button variant="secondary" size="sm" onClick={() => select(today)} disabled={selected === today}>Today</Button>} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]">
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="mb-2 flex items-center gap-1">
              <h2 className="aay-section-title min-w-0 flex-1 truncate text-sm font-semibold" aria-live="polite">{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h2>
              <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => shiftMonth(-1)}><ChevronLeft /></Button>
              <Button variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => shiftMonth(1)}><ChevronRight /></Button>
            </div>
            {summary.error ? <ErrorState error={summary.error} retry={summary.refetch} /> : (
              <div className={cn(summary.isLoading && "animate-pulse motion-reduce:animate-none")} aria-busy={summary.isLoading}>
                <MonthCalendar month={month} selected={selected} today={today} days={days} onSelect={select} />
              </div>
            )}
            <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--border)] pt-3 text-center [&>div]:min-w-0 [&_dd]:truncate [&_dt]:truncate">
              <div><dt className="text-[11px] text-[var(--muted)]">Days logged</dt><dd className="text-base font-semibold tabular-nums">{summary.data?.days.length ?? "–"}</dd></div>
              <div><dt className="text-[11px] text-[var(--muted)]">Entries</dt><dd className="text-base font-semibold tabular-nums">{summary.data?.total_entries ?? "–"}</dd></div>
              <div><dt className="text-[11px] text-[var(--muted)]">Time</dt><dd className="text-base font-semibold tabular-nums">{summary.data?.total_minutes ? fmtMinutes(summary.data.total_minutes) : "–"}</dd></div>
            </dl>
            <p className="mt-3 hidden text-[11px] leading-5 text-[var(--muted)] sm:block">
              <Kbd>←</Kbd> <Kbd>→</Kbd> <Kbd>↑</Kbd> <Kbd>↓</Kbd> move in the calendar · <Kbd>[</Kbd> <Kbd>]</Kbd> previous/next day · <Kbd>T</Kbd> today{canWrite && <> · <Kbd>N</Kbd> new entry</>}
            </p>
          </CardContent>
        </Card>
        <DayPanel key={selected} ws={ws} day={selected} today={today} canWrite={canWrite} onMove={moveDay} composerRef={composerRef} />
      </div>
    </>
  );
}

function DayPanel({ ws, day, today, canWrite, onMove, composerRef }: {
  ws: WorkspaceInfo; day: string; today: string; canWrite: boolean; onMove: (n: number) => void;
  composerRef: React.Ref<HTMLTextAreaElement>;
}) {
  const { data: me } = useMe();
  const q = useQuery({ queryKey: dk.day(ws.id, day), queryFn: () => diaryApi.day(ws.id, day) });
  const data = q.data;
  const total = (data?.entry_minutes ?? 0);
  const weekOf = isoDate(weekStart(parseIso(day)));
  return (
    <div className="grid gap-4">
      <Card>
        <div className="flex items-center gap-1 border-b border-[var(--border)] px-3 py-2 sm:px-4">
          <Button variant="ghost" size="icon-sm" aria-label="Previous day" onClick={() => onMove(-1)}><ChevronLeft /></Button>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" aria-live="polite">
            {longDate(day)}{day === today && <span className="ml-2 text-xs font-normal text-[var(--accent-strong)]">Today</span>}
          </h2>
          {total > 0 && <Badge tone="accent" className="shrink-0 tabular-nums">{fmtMinutes(total)} logged</Badge>}
          <Button variant="ghost" size="icon-sm" aria-label="Next day" onClick={() => onMove(1)}><ChevronRight /></Button>
        </div>
        <div className="grid gap-4 p-3 sm:p-4">
          {canWrite && <EntryComposer ws={ws} date={day} textareaRef={composerRef} />}
          {q.isLoading ? <LoadingRows rows={3} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> :
            data && data.entries.length > 0 ? <EntryList ws={ws} entries={data.entries} meId={me?.user.id} /> : (
              <KiriEmpty icon="clipboard" title="Nothing written for this day"
                description={canWrite ? "Jot down what you worked on — a line is enough. Press Ctrl+Enter to add it." : "Entries you write will appear here. You have view-only access in this workspace."} />
            )}
        </div>
      </Card>
      <Card>
        <CardHeader className="justify-start">
          <TimerIcon className="size-4 shrink-0 text-[var(--muted)]" aria-hidden />
          <CardTitle className="flex-1">Time logged that day</CardTitle>
          {data && data.activity_minutes > 0 && <span className="shrink-0 whitespace-nowrap text-sm tabular-nums">{fmtMinutes(data.activity_minutes)}</span>}
        </CardHeader>
        <CardContent>
          {q.isLoading ? <LoadingRows rows={2} /> : q.error ? null : data && data.activity.length > 0 ? (
            <ul className="grid gap-1.5">
              {data.activity.map((a) => (
                <li key={a.id} className="flex items-baseline gap-2 text-sm">
                  <span className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-[var(--muted)]" aria-hidden />
                  <span className="min-w-0 flex-1 truncate" title={[a.task_title ?? a.project_name ?? "General", a.note].filter(Boolean).join(" · ")}>{a.task_title ?? a.project_name ?? "General"}{a.note && <span className="text-[var(--muted)]"> · {a.note}</span>}</span>
                  {a.billable && <Badge tone="success" className="shrink-0">Billable</Badge>}
                  <span className="shrink-0 whitespace-nowrap tabular-nums text-[var(--fg-2)]">{fmtMinutes(a.minutes)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--muted)]">No time tracked on this day. <Link className="underline" href={`/w/${ws.slug}/time?week=${weekOf}`}>Open the timesheet</Link></p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// --- Project tab ---------------------------------------------------------------------------------

export function ProjectWorkLog({ workspace: ws, project }: ProjectTabProps) {
  const [today] = React.useState(() => isoDate(new Date()));
  const { data: me } = useMe();
  const canWrite = usePermission("worklog.create", { projectId: project.id });
  const lq = { project_id: project.id, user: "all" };
  const q = useQuery({ queryKey: dk.list(ws.id, lq), queryFn: () => diaryApi.list(ws.id, lq) });
  const grouped = React.useMemo(() => {
    const m = new Map<string, DiaryEntry[]>();
    for (const e of q.data ?? []) m.set(e.log_date, [...(m.get(e.log_date) ?? []), e]);
    return [...m.entries()];
  }, [q.data]);
  const entries = q.data ?? [];
  const total = entries.reduce((s, e) => s + (e.minutes ?? 0), 0);
  const target: Target = { type: "project", id: project.id, title: project.name };
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="grid gap-4">
        {canWrite && (
          <Card>
            <CardHeader><CardTitle>Log work on this project · today</CardTitle></CardHeader>
            <CardContent><EntryComposer ws={ws} date={today} projectTarget={target} /></CardContent>
          </Card>
        )}
        {q.isLoading ? <LoadingRows rows={4} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : grouped.length === 0 ? (
          <KiriEmpty icon="clipboard" title="No work log entries for this project yet"
            description={canWrite ? "Write what you did today above, or link an entry to this project from your Work log." : "Entries the team links to this project will show here."} />
        ) : (
          <Card>
            <ul className="divide-y divide-[var(--border)]">
              {grouped.map(([day, list]) => {
                const mins = list.reduce((s, e) => s + (e.minutes ?? 0), 0);
                return (
                  <li key={day} className="px-2 py-3 sm:px-3">
                    <h3 className="mb-1 flex items-baseline justify-between gap-2 px-2 text-xs font-semibold text-[var(--fg-2)]">
                      {shortDate(day)}{mins > 0 && <span className="shrink-0 font-normal tabular-nums text-[var(--muted)]">{fmtMinutes(mins)}</span>}
                    </h3>
                    <EntryList ws={ws} entries={list} meId={me?.user.id} showAuthor />
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>
      <Card>
        <CardContent className="grid gap-1 p-4">
          <p className="text-xs text-[var(--muted)]">Time noted in the log</p>
          <p className="truncate text-2xl font-semibold tabular-nums">{total ? fmtMinutes(total) : "–"}</p>
          <p className="text-xs text-[var(--fg-2)]">{entries.length} entr{entries.length === 1 ? "y" : "ies"} · {grouped.length} day{grouped.length === 1 ? "" : "s"}</p>
          <Link className="mt-2 text-xs font-medium text-[var(--accent-strong)] underline-offset-4 hover:underline" href={`/w/${ws.slug}/work-log`}>Open your full work log →</Link>
          <p className="mt-2 text-[11px] text-[var(--muted)]">Entries linked to this project are visible to its members. Everything else in your work log stays private.</p>
        </CardContent>
      </Card>
    </div>
  );
}

// --- Dashboard widget ----------------------------------------------------------------------------

export function TodayLogWidget({ workspace: ws }: WidgetProps) {
  const [today] = React.useState(() => isoDate(new Date()));
  const { data: me } = useMe();
  const canWrite = usePermission("worklog.create");
  const q = useQuery({ queryKey: dk.day(ws.id, today), queryFn: () => diaryApi.day(ws.id, today) });
  if (q.isLoading) return <LoadingRows rows={2} />;
  if (q.error) return <p className="text-sm text-[var(--muted)]">Work log not available.</p>;
  const entries = q.data?.entries ?? [];
  return (
    <div className="grid h-full content-start gap-3">
      <div className="flex min-w-0 items-baseline gap-2">
        <p className="min-w-0 flex-1 truncate text-sm text-[var(--fg-2)]">{entries.length ? `${entries.length} entr${entries.length === 1 ? "y" : "ies"} today` : "Nothing logged yet today."}</p>
        {q.data?.entry_minutes ? <span className="shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums">{fmtMinutes(q.data.entry_minutes)}</span> : null}
      </div>
      {entries.length > 0 && (
        <ul className="grid max-h-40 gap-1 overflow-y-auto">
          {entries.map((e) => (
            <li key={e.id} className="flex items-baseline gap-2 text-sm">
              <span className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-[var(--accent)]" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={e.body}>{e.body}</span>
              {e.minutes ? <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-[var(--muted)]">{fmtMinutes(e.minutes)}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {canWrite && me && <EntryComposer ws={ws} date={today} compact />}
      <Link className="text-xs underline" href={`/w/${ws.slug}/work-log?day=${today}`}>Open work log</Link>
    </div>
  );
}

// --- My Day section ------------------------------------------------------------------------------

export function TodayLogSummary({ ws }: { ws: WorkspaceInfo }) {
  const [today] = React.useState(() => isoDate(new Date()));
  const { data } = useQuery({ queryKey: dk.day(ws.id, today), queryFn: () => diaryApi.day(ws.id, today) });
  if (!data) return null;
  const n = data.entries.length;
  return (
    <p className="text-sm">Work log today: <strong>{n ? `${n} entr${n === 1 ? "y" : "ies"}` : "nothing yet"}</strong> · <Link className="underline" href={`/w/${ws.slug}/work-log?day=${today}`}>Write in your log</Link></p>
  );
}
