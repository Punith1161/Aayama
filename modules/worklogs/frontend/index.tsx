"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { Avatar, Badge, Button, Card, CardContent, CardHeader, CardTitle, NativeSelect, cn } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, PageHeader, KiriEmpty, defineModule, toast, useMe, usePermission,
  type ModulePageProps, type ProjectTabProps, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { addDays, fmtMinutes, isoDate, parseIso, weekStart, wk, worklogsApi, type Worklog } from "./api";
import { LogTimeDialog, type Target } from "./log-dialog";
import { Timer } from "./timer";
import { ProjectWorkLog, TodayLogSummary, TodayLogWidget, WorkLogPage } from "./work-log";
import { ProjectTimeline } from "./timeline";

const DAY = (d: Date) => d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });

function rowKey(w: Worklog) {
  return w.task_id ? `task:${w.task_id}` : w.project_id ? `project:${w.project_id}` : "general";
}
function rowTarget(w: Worklog): Target | null {
  if (w.task_id) return { type: "task", id: w.task_id, title: w.task_title ?? "Task" };
  if (w.project_id) return { type: "project", id: w.project_id, title: w.project_name ?? "Project" };
  return null;
}

function TimesheetPage({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const canLog = usePermission("worklog.create");
  const weekParam = searchParams.get("week");
  const monday = weekStart(weekParam && /^\d{4}-\d{2}-\d{2}$/.test(weekParam) ? parseIso(weekParam) : new Date());
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const from = isoDate(days[0]!);
  const to = isoDate(days[6]!);
  const query = { user: "me", from, to };
  const { data, isLoading, error, refetch } = useQuery({ queryKey: wk.list(ws.id, query), queryFn: () => worklogsApi.list(ws.id, query) });
  const [dialog, setDialog] = React.useState<{ open: boolean; date?: string; target?: Target | null; editing?: Worklog | null }>({ open: false });
  const remove = useMutation({
    mutationFn: (id: string) => worklogsApi.remove(ws.id, id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: wk.all(ws.id) }); toast.success("Worklog deleted"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete"),
  });
  React.useEffect(() => { document.title = `Time · ${ws.name}`; }, [ws.name]);
  const go = (d: Date) => router.replace(`${pathname}?week=${isoDate(weekStart(d))}`, { scroll: false });

  const items = data?.items ?? [];
  const rows = new Map<string, { target: Target | null; byDay: Record<string, number> }>();
  for (const w of items) {
    const r = rows.get(rowKey(w)) ?? { target: rowTarget(w), byDay: {} };
    r.byDay[w.work_date] = (r.byDay[w.work_date] ?? 0) + w.minutes;
    rows.set(rowKey(w), r);
  }
  const dayTotal = (d: string) => items.filter((w) => w.work_date === d).reduce((s, w) => s + w.minutes, 0);
  const today = isoDate(new Date());

  return (
    <>
      <PageHeader title="Time" icon="timer" description="Your weekly timesheet."
        actions={canLog && <Button onClick={() => setDialog({ open: true, date: today >= from && today <= to ? today : from })}><Plus /> Log time</Button>} />
      {canLog && <div className="mb-4"><Timer ws={ws} /></div>}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label="Previous week" onClick={() => go(addDays(monday, -7))}><ChevronLeft /></Button>
        <h2 className="aay-section-title whitespace-nowrap text-sm font-semibold tabular-nums" aria-live="polite">Week of {monday.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</h2>
        <Button variant="ghost" size="icon-sm" aria-label="Next week" onClick={() => go(addDays(monday, 7))}><ChevronRight /></Button>
        <Button variant="secondary" size="sm" onClick={() => go(new Date())}>This week</Button>
        <span className="ml-auto whitespace-nowrap text-sm tabular-nums">Total <strong>{fmtMinutes(data?.total_minutes ?? 0)}</strong></span>
      </div>
      {isLoading ? <LoadingRows rows={5} /> : error ? <ErrorState error={error} retry={refetch} /> : (
        <>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <caption className="sr-only">Minutes logged per day this week</caption>
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--muted)]">
                  <th scope="col" className="w-full px-3 py-2 font-medium">Task / project</th>
                  {days.map((d) => <th key={isoDate(d)} scope="col" className={cn("whitespace-nowrap px-2 py-2 text-right font-medium", isoDate(d) === today && "text-[var(--accent-strong)]")}>{DAY(d)}</th>)}
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.size === 0 && (
                  <tr><td colSpan={9} className="px-3 py-8 text-center text-[var(--muted)]">
                    {canLog ? "No time logged this week. Start the timer or log time to fill your timesheet." : "No time logged this week."}
                  </td></tr>
                )}
                {[...rows.entries()].map(([key, r]) => {
                  const total = Object.values(r.byDay).reduce((a, b) => a + b, 0);
                  return (
                    <tr key={key} className="border-b border-[var(--border)]">
                      <th scope="row" className="max-w-56 truncate px-3 py-2 text-left font-normal" title={r.target?.title ?? "General"}>{r.target?.title ?? "General"}</th>
                      {days.map((d) => {
                        const iso = isoDate(d);
                        const v = r.byDay[iso];
                        return (
                          <td key={iso} className="px-1 py-1 text-right">
                            {canLog ? (
                              <button type="button" onClick={() => setDialog({ open: true, date: iso, target: r.target })}
                                aria-label={`Log time on ${r.target?.title ?? "general"} for ${DAY(d)}${v ? ` (currently ${fmtMinutes(v)})` : ""}`}
                                className="w-full whitespace-nowrap rounded px-1 py-1 tabular-nums hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                                {v ? fmtMinutes(v) : <span className="text-[var(--muted)]">·</span>}
                              </button>
                            ) : <span className="tabular-nums">{v ? fmtMinutes(v) : "·"}</span>}
                          </td>
                        );
                      })}
                      <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums">{fmtMinutes(total)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="text-xs">
                  <th scope="row" className="px-3 py-2 text-left font-medium">Day total</th>
                  {days.map((d) => <td key={isoDate(d)} className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{fmtMinutes(dayTotal(isoDate(d)))}</td>)}
                  <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{fmtMinutes(data?.total_minutes ?? 0)}</td>
                </tr>
              </tfoot>
            </table>
          </Card>
          {items.length > 0 && (
            <Card className="mt-4">
              <CardHeader><CardTitle>Entries</CardTitle></CardHeader>
              <ul className="divide-y divide-[var(--border)]">
                {items.map((w) => (
                  <li key={w.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                    <span className="w-14 shrink-0 whitespace-nowrap text-xs tabular-nums text-[var(--muted)] sm:w-20">{DAY(parseIso(w.work_date))}</span>
                    <span className="min-w-0 flex-1 truncate" title={[w.task_title ?? w.project_name ?? "General", w.note].filter(Boolean).join(" · ")}>{w.task_title ?? w.project_name ?? "General"}{w.note && <span className="text-[var(--muted)]"> · {w.note}</span>}</span>
                    {w.billable && <Badge tone="success" className="shrink-0">Billable</Badge>}
                    <span className="w-16 shrink-0 whitespace-nowrap text-right font-medium tabular-nums">{fmtMinutes(w.minutes)}</span>
                    {w.user.id === me?.user.id && (
                      <span className="flex shrink-0 gap-1">
                        <Button variant="ghost" size="icon-sm" aria-label={`Edit ${fmtMinutes(w.minutes)} entry`} onClick={() => setDialog({ open: true, editing: w })}><Pencil /></Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`Delete ${fmtMinutes(w.minutes)} entry`} onClick={() => confirm("Delete this worklog?") && remove.mutate(w.id)}><Trash2 /></Button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      <LogTimeDialog ws={ws} open={dialog.open} onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))}
        initial={{ date: dialog.date, target: dialog.target }} editing={dialog.editing ?? null} />
    </>
  );
}

function ProjectTime({ workspace: ws, project }: ProjectTabProps) {
  const qc = useQueryClient();
  const [range, setRange] = React.useState<"all" | "week" | "month">("all");
  const canLog = usePermission("worklog.create", { projectId: project.id });
  const canManage = usePermission("worklog.delete", { projectId: project.id });
  const { data: me } = useMe();
  const now = new Date();
  const span = range === "week" ? { from: isoDate(weekStart(now)), to: isoDate(addDays(weekStart(now), 6)) }
    : range === "month" ? { from: isoDate(new Date(now.getFullYear(), now.getMonth(), 1)), to: isoDate(new Date(now.getFullYear(), now.getMonth() + 1, 0)) } : {};
  const totals = useQuery({ queryKey: wk.totals(ws.id, project.id, span), queryFn: () => worklogsApi.totals(ws.id, project.id, span) });
  const recentQ = { project_id: project.id, user: "all", ...span };
  const recent = useQuery({ queryKey: wk.list(ws.id, recentQ), queryFn: () => worklogsApi.list(ws.id, recentQ) });
  const [open, setOpen] = React.useState(false);
  const remove = useMutation({
    mutationFn: (id: string) => worklogsApi.remove(ws.id, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: wk.all(ws.id) }),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete"),
  });
  if (totals.isLoading) return <LoadingRows rows={4} />;
  if (totals.error) return <ErrorState error={totals.error} retry={totals.refetch} />;
  const t = totals.data!;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="pt-range" className="sr-only">Period</label>
        <NativeSelect id="pt-range" className="w-36" value={range} onChange={(e) => setRange(e.target.value as typeof range)}>
          <option value="all">All time</option><option value="month">This month</option><option value="week">This week</option>
        </NativeSelect>
        <span className="text-sm tabular-nums">Total <strong>{fmtMinutes(t.minutes)}</strong> · billable {fmtMinutes(t.billable_minutes)}</span>
        {canLog && <Button className="ml-auto" onClick={() => setOpen(true)}><Plus /> Log time</Button>}
      </div>
      {t.members.length === 0 ? (
        <KiriEmpty icon="timer" title="No time logged on this project yet"
          description={canLog ? "Log time against the project or one of its tasks." : "Time logged by the team will show here."}
          action={canLog ? <Button onClick={() => setOpen(true)}><Plus /> Log time</Button> : undefined} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="h-full">
            <CardHeader><CardTitle>By member</CardTitle></CardHeader>
            <CardContent>
              <ul className="grid gap-2">
                {t.members.map((m) => (
                  <li key={m.user.id} className="grid gap-1">
                    <div className="flex items-center gap-2 text-sm">
                      <Avatar name={m.user.display_name} src={m.user.avatar_url} size={22} />
                      <span className="min-w-0 flex-1 truncate" title={m.user.display_name}>{m.user.display_name}</span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">{fmtMinutes(m.minutes)}</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-2)]" aria-hidden>
                      <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.round((100 * m.minutes) / Math.max(1, t.members[0]!.minutes))}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
          <Card className="h-full">
            <CardHeader><CardTitle>Recent entries</CardTitle></CardHeader>
            <ul className="divide-y divide-[var(--border)]">
              {(recent.data?.items ?? []).slice(0, 20).map((w) => (
                <li key={w.id} className="flex items-center gap-2 px-4 py-2 text-sm">
                  <Avatar name={w.user.display_name} src={w.user.avatar_url} size={20} />
                  <span className="min-w-0 flex-1 truncate" title={[w.task_title ?? "Project", w.note].filter(Boolean).join(" · ")}>{w.task_title ?? "Project"}{w.note && <span className="text-[var(--muted)]"> · {w.note}</span>}</span>
                  <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-[var(--muted)]">{DAY(parseIso(w.work_date))}</span>
                  <span className="w-14 shrink-0 whitespace-nowrap text-right tabular-nums">{fmtMinutes(w.minutes)}</span>
                  {(canManage || w.user.id === me?.user.id) && (
                    <Button variant="ghost" size="icon-sm" aria-label="Delete entry" onClick={() => confirm("Delete this worklog?") && remove.mutate(w.id)}><Trash2 /></Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      <LogTimeDialog ws={ws} open={open} onOpenChange={setOpen} projectTarget={{ type: "project", id: project.id, title: project.name }} />
    </div>
  );
}

function ThisWeekWidget({ workspace: ws }: WidgetProps) {
  const monday = weekStart(new Date());
  const days = Array.from({ length: 7 }, (_, i) => isoDate(addDays(monday, i)));
  const q = { user: "me", from: days[0]!, to: days[6]! };
  const { data, isLoading, error } = useQuery({ queryKey: wk.list(ws.id, q), queryFn: () => worklogsApi.list(ws.id, q) });
  if (isLoading) return <LoadingRows rows={2} />;
  if (error) return <p className="text-sm text-[var(--muted)]">Not available.</p>;
  const per = days.map((d) => (data?.items ?? []).filter((w) => w.work_date === d).reduce((s, w) => s + w.minutes, 0));
  const max = Math.max(60, ...per);
  return (
    <div className="grid gap-3">
      <p className="truncate text-2xl font-semibold tabular-nums">{fmtMinutes(data?.total_minutes ?? 0)}<span className="ml-1 text-sm font-normal text-[var(--muted)]">this week</span></p>
      <ol className="flex h-16 items-end gap-1" aria-label="Minutes per day">
        {per.map((m, i) => (
          <li key={days[i]} className="flex flex-1 flex-col items-center gap-1">
            <span className="w-full rounded-t bg-[var(--accent)]" style={{ height: `${Math.round((48 * m) / max)}px`, minHeight: m ? 2 : 0 }} title={fmtMinutes(m)} aria-label={`${DAY(parseIso(days[i]!))}: ${fmtMinutes(m)}`} />
            <span className="text-[10px] text-[var(--muted)]" aria-hidden>{DAY(parseIso(days[i]!)).slice(0, 2)}</span>
          </li>
        ))}
      </ol>
      <Link className="text-xs underline" href={`/w/${ws.slug}/time`}>Open timesheet</Link>
    </div>
  );
}

function TodayTime({ workspace: ws }: { workspace: WorkspaceInfo }) {
  const today = isoDate(new Date());
  const q = { user: "me", from: today, to: today };
  const { data } = useQuery({ queryKey: wk.list(ws.id, q), queryFn: () => worklogsApi.list(ws.id, q) });
  if (!data) return null;
  return (
    <div className="grid gap-1">
      <p className="text-sm">Time logged today: <strong>{fmtMinutes(data.total_minutes)}</strong> · <Link className="underline" href={`/w/${ws.slug}/time`}>Timesheet</Link></p>
      <TodayLogSummary ws={ws} />
    </div>
  );
}

export default defineModule({
  key: "worklogs",
  pages: { time: TimesheetPage, "work-log": WorkLogPage },
  widgets: { "worklogs.this_week": ThisWeekWidget, "worklogs.today_log": TodayLogWidget },
  projectTabs: [
    { key: "timeline", label: "Timeline", order: 28, Component: ProjectTimeline },
    { key: "time", label: "Time", order: 30, Component: ProjectTime },
    { key: "work-log", label: "Work log", order: 31, Component: ProjectWorkLog },
  ],
  Today: TodayTime,
});
