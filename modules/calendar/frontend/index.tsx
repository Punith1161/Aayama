"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addDays, startOfDay } from "date-fns";
import { Plus } from "lucide-react";
import { Button } from "@aayama/ui";
import {
  ErrorState, LoadingRows, PicoEmpty, defineModule, usePermission,
  type ProjectTabProps, type QuickCaptureProvider, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { calendarApi } from "./api";
import { timeLabel } from "./dates";
import { EventDialog } from "./event-dialog";
import { EventDrawer } from "./event-drawer";
import { AgendaList, CalendarPage, useEventsInRange } from "./page";
import { describeParsed, parseEvent } from "./parse";

function EventList({ ws, days, limit, emptyText }: { ws: WorkspaceInfo; days: number; limit: number; emptyText: string }) {
  const [start] = React.useState(() => startOfDay(new Date()));
  const { data, isLoading, error, refetch } = useEventsInRange(ws, start, addDays(start, days));
  if (isLoading) return <LoadingRows rows={3} />;
  if (error) return <ErrorState error={error} retry={refetch} />;
  const now = Date.now();
  const list = (data ?? []).filter((e) => days > 1 ? new Date(e.ends_at).getTime() >= now || e.all_day : true).slice(0, limit);
  if (!list.length) {
    return <p className="text-sm text-[var(--muted)]">{emptyText} <Link className="underline" href={`/w/${ws.slug}/calendar`}>Open calendar</Link></p>;
  }
  return (
    <ul className="grid gap-1.5">
      {list.map((e) => (
        <li key={e.id} className="flex items-baseline gap-2 text-sm">
          <span className="w-24 shrink-0 tabular-nums text-xs text-[var(--muted)]">
            {days > 1 ? new Date(e.starts_at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : timeLabel(e)}
          </span>
          <Link href={`/w/${ws.slug}/calendar?event=${e.id}`} className="min-w-0 flex-1 truncate hover:underline">{e.title}</Link>
          {e.kind === "meeting" && <span className="text-xs text-[var(--accent-strong)]">Meeting</span>}
        </li>
      ))}
    </ul>
  );
}

function TodayWidget({ workspace, size }: WidgetProps) {
  return <EventList ws={workspace} days={1} limit={Math.max(3, size.h * 2)} emptyText="Nothing scheduled today." />;
}

function UpcomingWidget({ workspace, size }: WidgetProps) {
  return <EventList ws={workspace} days={14} limit={Math.max(4, size.h * 2)} emptyText="No upcoming events in the next two weeks." />;
}

function TodaySection({ workspace }: { workspace: WorkspaceInfo }) {
  return (
    <section aria-label={`Today's events in ${workspace.name}`} className="grid gap-2">
      <h3 className="text-sm font-semibold">Calendar</h3>
      <EventList ws={workspace} days={1} limit={10} emptyText="No events today." />
    </section>
  );
}

function ProjectCalendar({ workspace: ws, project }: ProjectTabProps) {
  const router = useRouter();
  const canCreate = usePermission("event.create", { projectId: project.id });
  const [start] = React.useState(() => startOfDay(new Date()));
  const [creating, setCreating] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const { data, isLoading, error, refetch } = useEventsInRange(ws, start, addDays(start, 90), { project_id: project.id });
  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Upcoming in {project.name}</h2>
        {canCreate && <Button size="sm" onClick={() => setCreating(true)}><Plus /> New event</Button>}
      </div>
      {isLoading ? <LoadingRows rows={4} /> : error ? <ErrorState error={error} retry={refetch} /> : (
        <AgendaList anchor={start} days={90} events={data ?? []} onOpen={setOpenId} empty={
          <PicoEmpty icon="calendar" title="No upcoming events for this project"
            description={canCreate ? "Schedule a kickoff, a review or a deadline. Only project members will see it." : "Project events will show up here."}
            action={canCreate ? <Button onClick={() => setCreating(true)}><Plus /> New event</Button> : undefined} />
        } />
      )}
      {creating && <EventDialog ws={ws} open onOpenChange={setCreating} draft={{ projectId: project.id }} lockProject
        onSaved={(e) => router.push(`/w/${ws.slug}/calendar?event=${e.id}`)} />}
      {openId && <EventDrawer ws={ws} eventId={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

const capture: QuickCaptureProvider = {
  id: "calendar.event",
  label: "Event",
  match: (text) => {
    const p = parseEvent(text);
    if (!p) return 0;
    return /\b(meeting|meet|call|appointment|dentist|doctor|lunch|dinner|sync|interview)\b/i.test(text) ? 0.85 : 0.6;
  },
  preview: (text) => {
    const p = parseEvent(text);
    return p ? describeParsed(p) : "Add an event";
  },
  run: async (text, { workspace }) => {
    const p = parseEvent(text);
    if (!p) throw new Error("Add a date or time, e.g. “Dentist on 12 Dec 10:30”.");
    const starts = p.start;
    const ends = p.allDay ? addDays(starts, 1) : new Date(starts.getTime() + 3_600_000);
    const ev = await calendarApi.create(workspace.id, {
      title: p.title, kind: p.kind, all_day: p.allDay, starts_at: starts.toISOString(), ends_at: ends.toISOString(),
    });
    return { href: `/w/${workspace.slug}/calendar?event=${ev.id}`, message: `Added “${ev.title}” to your calendar` };
  },
};

export default defineModule({
  key: "calendar",
  pages: { calendar: CalendarPage },
  widgets: { "calendar.today": TodayWidget, "calendar.upcoming": UpcomingWidget },
  projectTabs: [{ key: "calendar", label: "Calendar", order: 30, Component: ProjectCalendar }],
  Today: TodaySection,
  quickCapture: [capture],
});
