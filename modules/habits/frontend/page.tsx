"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, BookOpen, Check, Droplets, Flame, GraduationCap, Plus, Trash2, Trophy } from "lucide-react";
import {
  Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogFooter, Field, Input,
  NativeSelect, ProgressBar,
} from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, PageHeader, KiriEmpty, toast, usePermission, type ModulePageProps,
  type WorkspaceInfo,
} from "@aayama/sdk";
import { habitsApi, hk, lastDays, useHabits, useToggleCheckIn, type Book, type Goal, type Habit } from "./api";

const COLORS = ["#6366f1", "#0ea5e9", "#22c55e", "#f97316", "#ec4899", "#eab308"];

function dayLabel(d: string, style: "narrow" | "short" = "narrow") {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { weekday: style });
}
function longDate(d: string) {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}

export function HabitsPage({ workspace: ws }: ModulePageProps) {
  const canCreate = usePermission("habit.create");
  const [range, setRange] = React.useState<7 | 30>(7);
  const [adding, setAdding] = React.useState(false);
  return (
    <>
      <PageHeader title="Habits" icon="target" description="Small things, done often. Streaks, water, reading and learning."
        actions={<>
          <div role="group" aria-label="Range" className="flex shrink-0 rounded-[var(--radius-md)] bg-[var(--surface-2)] p-0.5">
            {([7, 30] as const).map((r) => (
              <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}
                className={`rounded px-2.5 py-1 text-xs ${range === r ? "bg-[var(--surface)] font-medium shadow-sm" : "text-[var(--muted)]"}`}>{r} days</button>
            ))}
          </div>
          {canCreate && <Button onClick={() => setAdding(true)}><Plus /> New habit</Button>}
        </>} />
      <HabitGrid ws={ws} days={range} onAdd={canCreate ? () => setAdding(true) : undefined} />
      <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <WaterCard ws={ws} />
        <ReadingCard ws={ws} />
        <GoalsCard ws={ws} />
      </div>
      <NewHabitDialog ws={ws} open={adding} onOpenChange={setAdding} />
    </>
  );
}

function HabitGrid({ ws, days, onAdd }: { ws: WorkspaceInfo; days: 7 | 30; onAdd?: () => void }) {
  const q = useHabits(ws, 30);
  const toggle = useToggleCheckIn(ws);
  const canUpdate = usePermission("habit.update");
  const canDelete = usePermission("habit.delete");
  const qc = useQueryClient();
  const archive = useMutation({
    mutationFn: (h: Habit) => habitsApi.update(ws.id, h.id, { archived: true }),
    onSuccess: (h) => { qc.invalidateQueries({ queryKey: hk.all(ws.id) }); toast.success(`Archived ${h.name}`); },
  });
  const remove = useMutation({
    mutationFn: (h: Habit) => habitsApi.remove(ws.id, h.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: hk.all(ws.id) }); toast.success("Habit deleted"); },
  });
  if (q.isLoading) return <LoadingRows rows={4} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const { today, items } = q.data!;
  if (!items.length) {
    return <KiriEmpty icon="target" title="No habits yet" description="Start with one small daily habit — like a 10-minute walk."
      action={onAdd ? <Button onClick={onAdd}><Plus /> Add your first habit</Button> : undefined} />;
  }
  const cols = lastDays(today, days);
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Habit check-ins for the last {days} days. Toggle a cell to check in.</caption>
        <thead>
          <tr className="border-b border-[var(--border)] text-xs text-[var(--muted)]">
            <th scope="col" className="px-4 py-2 text-left font-medium">Habit</th>
            {cols.map((d) => (
              <th key={d} scope="col" className={`px-0.5 py-2 text-center font-medium ${d === today ? "text-[var(--accent-strong)]" : ""}`}>
                <abbr title={longDate(d)} className="no-underline">{days === 7 ? dayLabel(d, "short") : Number(d.slice(8))}</abbr>
              </th>
            ))}
            <th scope="col" className="px-3 py-2 text-right font-medium">Streak</th>
            {(canUpdate || canDelete) && <th scope="col" className="px-2"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {items.map((h) => (
            <tr key={h.id}>
              <th scope="row" className="min-w-40 max-w-64 px-4 py-2 text-left font-normal">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: h.color }} aria-hidden />
                  <span className="min-w-0 truncate font-medium" title={h.name}>{h.name}</span>
                </div>
                <div className="truncate pl-[18px] text-xs tabular-nums text-[var(--muted)]">
                  {h.cadence === "daily" ? (h.target_per_period > 1 ? `${h.target_per_period}× a day` : "Daily") : `${h.period_progress}/${h.target_per_period} days this week`}
                </div>
              </th>
              {cols.map((d) => {
                const done = (h.logs[d] ?? 0) > 0;
                return (
                  <td key={d} className="px-0.5 py-2 text-center">
                    <button type="button" disabled={!canUpdate || toggle.isPending && toggle.variables?.habit.id === h.id && toggle.variables.date === d}
                      aria-pressed={done} aria-label={`${h.name}, ${longDate(d)}: ${done ? "done" : "not done"}`}
                      onClick={() => toggle.mutate({ habit: h, date: d, done })}
                      className={`inline-flex items-center justify-center rounded-md border transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-default ${days === 7 ? "size-8" : "size-5"} ${done ? "border-transparent text-white" : "border-[var(--border)] hover:bg-[var(--surface-2)]"}`}
                      style={done ? { background: h.color } : undefined}>
                      {done && <Check className={days === 7 ? "size-4" : "size-3"} aria-hidden />}
                    </button>
                  </td>
                );
              })}
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                <span className="inline-flex items-center gap-1" title={`Best: ${h.best_streak} ${h.streak_unit}s`}>
                  <Flame className={`size-4 ${h.current_streak ? "text-[var(--warning)]" : "text-[var(--muted)]"}`} aria-hidden />
                  {h.current_streak}<span className="sr-only"> {h.streak_unit} streak, best {h.best_streak}</span>
                </span>
              </td>
              {(canUpdate || canDelete) && (
                <td className="whitespace-nowrap px-2 text-right">
                  {canUpdate && <Button variant="ghost" size="icon-sm" aria-label={`Archive ${h.name}`} onClick={() => archive.mutate(h)}><Archive /></Button>}
                  {canDelete && <Button variant="ghost" size="icon-sm" aria-label={`Delete ${h.name}`} onClick={() => { if (window.confirm(`Delete ${h.name} and its history?`)) remove.mutate(h); }}><Trash2 /></Button>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function NewHabitDialog({ ws, open, onOpenChange }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const blank = { name: "", cadence: "daily", target_per_period: 1, color: COLORS[0]! };
  const [form, setForm] = React.useState(blank);
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) { setWasOpen(open); if (open) setForm(blank); }
  const save = useMutation({
    mutationFn: () => habitsApi.create(ws.id, { ...form, name: form.name.trim() }),
    onSuccess: (h) => { qc.invalidateQueries({ queryKey: hk.all(ws.id) }); onOpenChange(false); toast.success(`Added ${h.name}`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add habit"),
  });
  const max = form.cadence === "weekly" ? 7 : 20;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New habit">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (form.name.trim()) save.mutate(); }}>
          <Field id="h-name" label="Name"><Input autoFocus required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Workout" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id="h-cadence" label="How often">
              <NativeSelect value={form.cadence} onChange={(e) => setForm({ ...form, cadence: e.target.value, target_per_period: 1 })}>
                <option value="daily">Every day</option><option value="weekly">Some days a week</option>
              </NativeSelect>
            </Field>
            <Field id="h-target" label={form.cadence === "weekly" ? "Days per week" : "Times per day"}>
              <Input type="number" min={1} max={max} value={form.target_per_period}
                onChange={(e) => setForm({ ...form, target_per_period: Math.max(1, Math.min(max, Math.trunc(Number(e.target.value) || 1))) })} />
            </Field>
          </div>
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">Colour</legend>
            <div className="flex gap-2">
              {COLORS.map((c) => (
                <label key={c} className="cursor-pointer">
                  <input type="radio" name="h-color" value={c} checked={form.color === c} onChange={() => setForm({ ...form, color: c })} className="peer sr-only" />
                  <span className="block size-7 rounded-full ring-offset-2 ring-offset-[var(--surface)] peer-checked:ring-2 peer-checked:ring-[var(--fg)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--ring)]" style={{ background: c }} />
                  <span className="sr-only">{c}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <DialogFooter><Button type="submit" loading={save.isPending} disabled={!form.name.trim()}>Add habit</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function WaterCard({ ws, compact }: { ws: WorkspaceInfo; compact?: boolean }) {
  const qc = useQueryClient();
  const canUpdate = usePermission("habit.update");
  const q = useQuery({ queryKey: hk.water(ws.id), queryFn: () => habitsApi.water(ws.id) });
  const add = useMutation({
    mutationFn: (ml: number) => habitsApi.addWater(ws.id, ml),
    onMutate: async (ml) => {
      await qc.cancelQueries({ queryKey: hk.water(ws.id) });
      const prev = qc.getQueryData<typeof q.data>(hk.water(ws.id));
      if (prev) {
        const next = Math.max(0, prev.ml + ml);
        qc.setQueryData(hk.water(ws.id), { ...prev, ml: next, percent: Math.min(100, Math.floor((next * 100) / prev.goal_ml)) });
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(hk.water(ws.id), ctx.prev); toast.error("Couldn't log water"); },
    onSuccess: (w) => qc.setQueryData(hk.water(ws.id), w),
  });
  const body = q.isLoading ? <LoadingRows rows={2} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : (
    <div className="grid gap-3">
      <p className="flex flex-wrap items-baseline gap-x-1 text-2xl font-semibold tabular-nums">{(q.data!.ml / 1000).toFixed(2)} L <span className="text-sm font-normal text-[var(--muted)]">of {(q.data!.goal_ml / 1000).toFixed(1)} L</span></p>
      <ProgressBar value={q.data!.percent} label={`Water: ${q.data!.ml} of ${q.data!.goal_ml} ml`} />
      {canUpdate && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => add.mutate(250)}><Plus /> 250 ml</Button>
          {!compact && <Button size="sm" variant="secondary" onClick={() => add.mutate(500)}>+500 ml</Button>}
          <Button size="sm" variant="ghost" disabled={q.data!.ml === 0} onClick={() => add.mutate(-250)} aria-label="Remove 250 ml">−250</Button>
        </div>
      )}
      {!compact && (
        <ol className="flex items-end gap-1" aria-label="Last 7 days">
          {q.data!.history.map((d) => (
            <li key={d.log_date} className="flex flex-1 flex-col items-center gap-1" title={`${d.ml} ml`}>
              <div className="w-full rounded-sm bg-[var(--accent-soft)]" style={{ height: 4 + Math.min(40, (d.ml / q.data!.goal_ml) * 40) }} aria-hidden />
              <span className="text-[10px] text-[var(--muted)]">{dayLabel(d.log_date)}<span className="sr-only">: {d.ml} ml</span></span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
  if (compact) return body;
  return <Card className="h-full"><CardHeader><CardTitle className="flex items-center gap-2"><Droplets className="size-4 text-[var(--accent)]" aria-hidden /> Water</CardTitle></CardHeader><CardContent>{body}</CardContent></Card>;
}

export function ReadingCard({ ws, compact }: { ws: WorkspaceInfo; compact?: boolean }) {
  const qc = useQueryClient();
  const canCreate = usePermission("habit.create");
  const canUpdate = usePermission("habit.update");
  const q = useQuery({ queryKey: hk.books(ws.id), queryFn: () => habitsApi.books(ws.id) });
  const [title, setTitle] = React.useState("");
  const [pagesFor, setPagesFor] = React.useState<Record<string, string>>({});
  const create = useMutation({
    mutationFn: () => habitsApi.createBook(ws.id, { title: title.trim(), status: "reading" }),
    onSuccess: () => { setTitle(""); qc.invalidateQueries({ queryKey: hk.books(ws.id) }); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add book"),
  });
  const log = useMutation({
    mutationFn: ({ b, pages }: { b: Book; pages: number }) => habitsApi.read(ws.id, b.id, pages),
    onSuccess: (b) => { setPagesFor((p) => ({ ...p, [b.id]: "" })); qc.invalidateQueries({ queryKey: hk.books(ws.id) }); if (b.status === "finished") toast.success(`Finished ${b.title}!`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't log pages"),
  });
  const setStatus = useMutation({
    mutationFn: ({ b, status }: { b: Book; status: Book["status"] }) => habitsApi.updateBook(ws.id, b.id, { status }),
    onSuccess: () => qc.invalidateQueries({ queryKey: hk.books(ws.id) }),
  });
  const books = (q.data ?? []).filter((b) => !compact || b.status === "reading");
  const body = q.isLoading ? <LoadingRows rows={2} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : (
    <div className="grid gap-3">
      {books.length === 0 && <p className="text-sm text-[var(--muted)]">{compact ? "Not reading anything right now." : "Add a book you're reading or want to read."}</p>}
      <ul className="grid gap-3">
        {books.slice(0, compact ? 3 : 20).map((b) => (
          <li key={b.id} className="grid gap-1.5">
            <div className="flex items-start justify-between gap-2 text-sm">
              <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]" title={b.author ? `${b.title} · ${b.author}` : b.title}><span className="font-medium">{b.title}</span>{b.author && <span className="text-[var(--muted)]"> · {b.author}</span>}</span>
              {b.status !== "reading" && <Badge className="shrink-0" tone={b.status === "finished" ? "success" : "neutral"}>{b.status === "finished" ? "Finished" : "Want to read"}</Badge>}
            </div>
            {b.status !== "want" && <div className="flex items-center gap-2"><ProgressBar value={b.progress_percent} label={`${b.title} progress`} /><span className="w-24 shrink-0 text-right text-xs tabular-nums text-[var(--muted)]">{b.total_pages ? `${b.pages_read}/${b.total_pages} p` : `${b.pages_read} p`}</span></div>}
            {!compact && canUpdate && b.status !== "finished" && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); const n = Math.trunc(Number(pagesFor[b.id])); if (n > 0) log.mutate({ b, pages: n }); }}>
                <label htmlFor={`pages-${b.id}`} className="sr-only">Pages read in {b.title}</label>
                <Input id={`pages-${b.id}`} type="number" min={1} className="h-8 w-24" placeholder="Pages" value={pagesFor[b.id] ?? ""} onChange={(e) => setPagesFor({ ...pagesFor, [b.id]: e.target.value })} />
                <Button size="sm" variant="secondary" type="submit">Log</Button>
                {b.status === "want" && <Button size="sm" variant="ghost" type="button" onClick={() => setStatus.mutate({ b, status: "reading" })}>Start</Button>}
              </form>
            )}
          </li>
        ))}
      </ul>
      {!compact && canCreate && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) create.mutate(); }}>
          <label htmlFor="new-book" className="sr-only">Book title</label>
          <Input id="new-book" maxLength={200} placeholder="Add a book…" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!title.trim()} loading={create.isPending}>Add</Button>
        </form>
      )}
    </div>
  );
  if (compact) return body;
  return <Card className="h-full"><CardHeader><CardTitle className="flex items-center gap-2"><BookOpen className="size-4 text-[var(--accent)]" aria-hidden /> Reading</CardTitle></CardHeader><CardContent>{body}</CardContent></Card>;
}

function GoalsCard({ ws }: { ws: WorkspaceInfo }) {
  const qc = useQueryClient();
  const canCreate = usePermission("habit.create");
  const canUpdate = usePermission("habit.update");
  const q = useQuery({ queryKey: hk.goals(ws.id), queryFn: () => habitsApi.goals(ws.id) });
  const [title, setTitle] = React.useState("");
  const create = useMutation({
    mutationFn: () => habitsApi.createGoal(ws.id, { title: title.trim() }),
    onSuccess: () => { setTitle(""); qc.invalidateQueries({ queryKey: hk.goals(ws.id) }); },
  });
  const update = useMutation({
    mutationFn: ({ g, progress }: { g: Goal; progress: number }) => habitsApi.updateGoal(ws.id, g.id, { progress_percent: progress }),
    onSuccess: () => qc.invalidateQueries({ queryKey: hk.goals(ws.id) }),
    onError: () => toast.error("Couldn't update goal"),
  });
  const remove = useMutation({
    mutationFn: (g: Goal) => habitsApi.removeGoal(ws.id, g.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: hk.goals(ws.id) }),
  });
  return (
    <Card className="h-full">
      <CardHeader><CardTitle className="flex items-center gap-2"><GraduationCap className="size-4 text-[var(--accent)]" aria-hidden /> Learning goals</CardTitle></CardHeader>
      <CardContent className="grid gap-3">
        {q.isLoading ? <LoadingRows rows={2} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : (
          <>
            {q.data!.length === 0 && <p className="text-sm text-[var(--muted)]">What do you want to learn? Add a goal and track progress.</p>}
            <ul className="grid gap-3">
              {q.data!.map((g) => (
                <li key={g.id} className="grid gap-1.5">
                  <div className="flex items-start justify-between gap-2 text-sm">
                    <span className="line-clamp-2 min-w-0 font-medium [overflow-wrap:anywhere]" title={g.title}>{g.progress_percent === 100 && <Trophy className="mr-1 inline size-3.5 text-[var(--warning)]" aria-hidden />}{g.title}</span>
                    {g.target_date && <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-[var(--muted)]">by {new Date(`${g.target_date}T00:00:00`).toLocaleDateString()}</span>}
                  </div>
                  {canUpdate ? (
                    <div className="flex items-center gap-2">
                      <input type="range" min={0} max={100} step={5} defaultValue={g.progress_percent} aria-label={`${g.title} progress`}
                        className="flex-1 accent-[var(--accent)]"
                        onPointerUp={(e) => update.mutate({ g, progress: Number((e.target as HTMLInputElement).value) })}
                        onKeyUp={(e) => update.mutate({ g, progress: Number((e.target as HTMLInputElement).value) })} />
                      <span className="w-10 text-right text-xs tabular-nums text-[var(--muted)]">{g.progress_percent}%</span>
                      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${g.title}`} onClick={() => remove.mutate(g)}><Trash2 /></Button>
                    </div>
                  ) : <ProgressBar value={g.progress_percent} label={`${g.title} progress`} />}
                </li>
              ))}
            </ul>
            {canCreate && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) create.mutate(); }}>
                <label htmlFor="new-goal" className="sr-only">Learning goal</label>
                <Input id="new-goal" maxLength={200} placeholder="Learn Spanish basics…" value={title} onChange={(e) => setTitle(e.target.value)} />
                <Button type="submit" variant="secondary" disabled={!title.trim()} loading={create.isPending}>Add</Button>
              </form>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
