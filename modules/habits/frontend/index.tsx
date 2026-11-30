"use client";
import * as React from "react";
import Link from "next/link";
import { Flame } from "lucide-react";
import { Checkbox } from "@aayama/ui";
import { ErrorState, LoadingRows, defineModule, usePermission, type WidgetProps, type WorkspaceInfo } from "@aayama/sdk";
import { useHabits, useToggleCheckIn } from "./api";
import { HabitsPage, ReadingCard, WaterCard } from "./page";
import { habitCapture, readingCapture, waterCapture } from "./capture";

function TodayList({ ws, onlyDue }: { ws: WorkspaceInfo; onlyDue: boolean }) {
  const q = useHabits(ws, 7);
  const toggle = useToggleCheckIn(ws);
  const canUpdate = usePermission("habit.update", { workspaceId: ws.id });
  if (q.isLoading) return <LoadingRows rows={2} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const { today, items } = q.data!;
  const shown = items.filter((h) => !onlyDue || h.due_today || h.done_today);
  if (!items.length) return <p className="text-sm text-[var(--muted)]">No habits yet. <Link className="underline" href={`/w/${ws.slug}/habits`}>Add one</Link></p>;
  if (!shown.length) return <p className="text-sm text-[var(--muted)]">Nothing due today.</p>;
  return (
    <ul className="grid gap-2">
      {shown.map((h) => {
        const done = (h.logs[today] ?? 0) > 0;
        const id = `today-${ws.id}-${h.id}`;
        return (
          <li key={h.id} className="flex items-center gap-2 text-sm">
            <Checkbox id={id} className="shrink-0" checked={done} disabled={!canUpdate} onCheckedChange={() => toggle.mutate({ habit: h, date: today, done })} />
            <label htmlFor={id} title={h.name} className={`min-w-0 flex-1 truncate ${done ? "text-[var(--muted)] line-through" : ""}`}>{h.name}</label>
            {h.current_streak > 0 && <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums text-[var(--muted)]"><Flame className="size-3 text-[var(--warning)]" aria-hidden />{h.current_streak}<span className="sr-only"> {h.streak_unit} streak</span></span>}
          </li>
        );
      })}
    </ul>
  );
}

function TodayWidget({ workspace }: WidgetProps) {
  return <TodayList ws={workspace} onlyDue={false} />;
}

function StreaksWidget({ workspace: ws, size }: WidgetProps) {
  const q = useHabits(ws, 7);
  if (q.isLoading) return <LoadingRows rows={2} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const items = [...q.data!.items].sort((a, b) => b.current_streak - a.current_streak).slice(0, Math.max(2, size.h * 2));
  if (!items.length) return <p className="text-sm text-[var(--muted)]">No habits yet.</p>;
  return (
    <table className="w-full table-fixed text-sm">
      <caption className="sr-only">Current and best streaks</caption>
      <thead><tr className="text-left text-xs text-[var(--muted)]"><th scope="col" className="font-medium">Habit</th><th scope="col" className="w-16 text-right font-medium">Now</th><th scope="col" className="w-14 text-right font-medium">Best</th></tr></thead>
      <tbody>
        {items.map((h) => (
          <tr key={h.id} className="border-t border-[var(--border)]">
            <td className="truncate py-1.5 pr-2" title={h.name}>{h.name}</td>
            <td className="whitespace-nowrap py-1.5 text-right tabular-nums"><Flame className={`mr-0.5 inline size-3.5 ${h.current_streak ? "text-[var(--warning)]" : "text-[var(--muted)]"}`} aria-hidden />{h.current_streak} {h.streak_unit === "week" ? "w" : "d"}</td>
            <td className="whitespace-nowrap py-1.5 text-right tabular-nums text-[var(--muted)]">{h.best_streak} {h.streak_unit === "week" ? "w" : "d"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function WaterWidget({ workspace }: WidgetProps) {
  return <WaterCard ws={workspace} compact />;
}

function ReadingWidget({ workspace }: WidgetProps) {
  return <ReadingCard ws={workspace} compact />;
}

function HabitsToday({ workspace }: { workspace: WorkspaceInfo }) {
  return (
    <section aria-label="Habits due today">
      <h3 className="aay-section-title mb-2 text-sm font-medium">Habits</h3>
      <TodayList ws={workspace} onlyDue />
    </section>
  );
}

export default defineModule({
  key: "habits",
  pages: { habits: HabitsPage },
  widgets: {
    "habits.today": TodayWidget,
    "habits.streaks": StreaksWidget,
    "habits.water": WaterWidget,
    "habits.reading": ReadingWidget,
  },
  Today: HabitsToday,
  quickCapture: [waterCapture, readingCapture, habitCapture],
});
