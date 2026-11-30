"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { addDays, eachDayOfInterval, format, isSameMonth, isToday } from "date-fns";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button, Card, cn } from "@aayama/ui";
import { ErrorState, LoadingRows, PageHeader, PicoEmpty, usePermission, type ModulePageProps, type WorkspaceInfo } from "@aayama/sdk";
import { calKeys, calendarApi, type CalendarEvent } from "./api";
import {
  VIEWS, browserTimeZone, eventsOn, parseDateParam, parseView, rangeFor, step, timeLabel, titleFor, toDateParam, type View,
} from "./dates";
import { EventDialog, type EventDraft } from "./event-dialog";
import { EventDrawer } from "./event-drawer";

export function useEventsInRange(ws: WorkspaceInfo, start: Date, end: Date, extra: { project_id?: string } = {}) {
  const filters = { start: start.toISOString(), end: end.toISOString(), ...extra };
  return useQuery({
    queryKey: calKeys.range(ws.id, filters),
    queryFn: async () => (await calendarApi.list(ws.id, { ...filters, limit: 500 })).items,
  });
}

function EventPill({ e, onOpen, compact }: { e: CalendarEvent; onOpen: (id: string) => void; compact?: boolean }) {
  return (
    <button type="button" onClick={() => onOpen(e.id)}
      className={cn("w-full truncate rounded px-1.5 py-0.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        e.all_day ? "bg-[var(--accent)] text-[var(--accent-fg)]" : e.kind === "meeting" ? "bg-[var(--accent-soft)] text-[var(--accent-strong)]" : "bg-[var(--surface-2)] hover:bg-[var(--surface-3)]")}
      aria-label={`${e.title}, ${timeLabel(e)}${e.kind === "meeting" ? ", meeting" : ""}`}>
      {!e.all_day && !compact && <span className="mr-1 tabular-nums opacity-70">{format(new Date(e.starts_at), "HH:mm")}</span>}
      {e.title}
    </button>
  );
}

function MonthView({ anchor, events, onOpen, onNew }: { anchor: Date; events: CalendarEvent[]; onOpen: (id: string) => void; onNew?: (d: Date) => void }) {
  const { start, end } = rangeFor("month", anchor);
  const days = eachDayOfInterval({ start, end: addDays(end, -1) });
  return (
    <Card className="overflow-hidden">
      <div className="grid grid-cols-7 border-b border-[var(--border)] text-xs font-medium text-[var(--muted)]" aria-hidden>
        {days.slice(0, 7).map((d) => <div key={d.toISOString()} className="px-2 py-1.5"><span className="hidden sm:inline">{format(d, "EEE")}</span><span className="sm:hidden">{format(d, "EEEEE")}</span></div>)}
      </div>
      <ol className="grid grid-cols-7" aria-label={format(anchor, "MMMM yyyy")}>
        {days.map((d) => {
          const list = eventsOn(events, d);
          return (
            <li key={d.toISOString()} className={cn("min-h-16 border-b border-r border-[var(--border)] p-1 sm:min-h-24", !isSameMonth(d, anchor) && "bg-[var(--surface-2)]/40 text-[var(--muted)]")}
              aria-label={`${format(d, "EEEE d MMMM")}: ${list.length} event${list.length === 1 ? "" : "s"}`}>
              <div className="mb-0.5 flex items-center justify-between">
                <span className={cn("inline-flex size-6 items-center justify-center rounded-full text-xs", isToday(d) && "bg-[var(--accent)] font-semibold text-[var(--accent-fg)]")}>{format(d, "d")}</span>
                {onNew && (
                  <button type="button" onClick={() => onNew(d)} aria-label={`New event on ${format(d, "d MMMM")}`}
                    className="rounded p-0.5 text-[var(--muted)] opacity-0 hover:bg-[var(--surface-2)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] [li:hover_&]:opacity-100">
                    <Plus className="size-3" />
                  </button>
                )}
              </div>
              <div className="grid gap-0.5">
                {list.slice(0, 3).map((e) => <EventPill key={e.id} e={e} onOpen={onOpen} compact />)}
                {list.length > 3 && <span className="px-1 text-[10px] text-[var(--muted)]">+{list.length - 3} more</span>}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function WeekView({ anchor, events, onOpen, onNew }: { anchor: Date; events: CalendarEvent[]; onOpen: (id: string) => void; onNew?: (d: Date) => void }) {
  const { start } = rangeFor("week", anchor);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return (
    <ol className="grid gap-2 md:grid-cols-7" aria-label="Week">
      {days.map((d) => {
        const list = eventsOn(events, d);
        return (
          <li key={d.toISOString()} className={cn("grid min-h-24 content-start gap-1 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-2 md:min-h-64", isToday(d) && "border-[var(--accent)]")}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold"><span className="text-[var(--muted)]">{format(d, "EEE")}</span> {format(d, "d MMM")}</h3>
              {onNew && <button type="button" onClick={() => onNew(d)} aria-label={`New event on ${format(d, "d MMMM")}`} className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"><Plus className="size-3" /></button>}
            </div>
            {list.length === 0 ? <p className="text-xs text-[var(--muted)]">—</p> : list.map((e) => <EventPill key={e.id} e={e} onOpen={onOpen} />)}
          </li>
        );
      })}
    </ol>
  );
}

export function AgendaList({ anchor, days = 30, events, onOpen, empty }: { anchor: Date; days?: number; events: CalendarEvent[]; onOpen: (id: string) => void; empty?: React.ReactNode }) {
  const groups = Array.from({ length: days }, (_, i) => addDays(anchor, i)).map((d) => ({ d, list: eventsOn(events, d) })).filter((g) => g.list.length);
  if (!groups.length) return <>{empty}</>;
  return (
    <ol className="grid gap-4">
      {groups.map(({ d, list }) => (
        <li key={d.toISOString()}>
          <h3 className={cn("mb-1 text-sm font-semibold", isToday(d) && "text-[var(--accent-strong)]")}>{isToday(d) ? "Today · " : ""}{format(d, "EEEE d MMMM")}</h3>
          <ul className="divide-y divide-[var(--border)] rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)]">
            {list.map((e) => (
              <li key={e.id}>
                <button type="button" onClick={() => onOpen(e.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)] focus-visible:outline-none">
                  <span className="w-24 shrink-0 tabular-nums text-xs text-[var(--muted)]">{timeLabel(e)}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{e.title}</span>
                  {e.kind === "meeting" && <span className="text-xs text-[var(--accent-strong)]">Meeting</span>}
                  {e.location && <span className="hidden truncate text-xs text-[var(--muted)] sm:inline">{e.location}</span>}
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

export function CalendarPage({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const view = parseView(searchParams.get("view"));
  const anchor = parseDateParam(searchParams.get("date"));
  const openId = searchParams.get("event");
  const canCreate = usePermission("event.create");
  const [draft, setDraft] = React.useState<EventDraft | null>(null);
  const { start, end } = rangeFor(view, anchor);
  const { data, isLoading, error, refetch } = useEventsInRange(ws, start, end);

  const go = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(patch)) { if (v === null) p.delete(k); else p.set(k, v); }
    router.replace(`/w/${ws.slug}/calendar${p.toString() ? `?${p}` : ""}`, { scroll: false });
  };
  const open = (id: string) => go({ event: id });
  const newOn = canCreate ? (d: Date) => setDraft({ start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0) }) : undefined;

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable=true], [role=dialog]"))) return;
      if (e.key === "ArrowLeft" && e.altKey) go({ date: toDateParam(step(view, anchor, -1)) });
      else if (e.key === "ArrowRight" && e.altKey) go({ date: toDateParam(step(view, anchor, 1)) });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const events = data ?? [];
  return (
    <>
      <PageHeader title="Calendar" icon="calendar" description={`Events and meetings · shown in ${browserTimeZone()}`}
        actions={canCreate && <Button onClick={() => setDraft({})}><Plus /> New event</Button>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button variant="secondary" size="icon-sm" aria-label="Previous (Alt+←)" onClick={() => go({ date: toDateParam(step(view, anchor, -1)) })}><ChevronLeft /></Button>
          <Button variant="secondary" size="sm" onClick={() => go({ date: null })}>Today</Button>
          <Button variant="secondary" size="icon-sm" aria-label="Next (Alt+→)" onClick={() => go({ date: toDateParam(step(view, anchor, 1)) })}><ChevronRight /></Button>
        </div>
        <h2 className="text-base font-semibold" aria-live="polite">{titleFor(view, anchor)}</h2>
        <div role="tablist" aria-label="Calendar view" className="ml-auto inline-flex rounded-[var(--radius-md)] border border-[var(--border)] p-0.5">
          {VIEWS.map((v) => (
            <button key={v.key} role="tab" type="button" aria-selected={view === v.key} onClick={() => go({ view: v.key as View })}
              className={cn("rounded px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]", view === v.key ? "bg-[var(--surface-2)] font-medium" : "text-[var(--muted)] hover:text-[var(--fg)]")}>
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {isLoading ? <LoadingRows rows={6} /> : error ? <ErrorState error={error} retry={refetch} /> : (
        view === "month" ? <MonthView anchor={anchor} events={events} onOpen={open} onNew={newOn} />
          : view === "week" ? <WeekView anchor={anchor} events={events} onOpen={open} onNew={newOn} />
            : <AgendaList anchor={anchor} events={events} onOpen={open} empty={
              <PicoEmpty icon="calendar" title="Nothing scheduled in the next 30 days"
                description={canCreate ? "Add an event or a meeting, or type “Meeting with Ravi tomorrow 3pm” in the command palette (Ctrl K)." : "Events you're invited to will show up here."}
                action={canCreate ? <Button onClick={() => setDraft({})}><Plus /> New event</Button> : undefined} />
            } />
      )}
      {!isLoading && !error && events.length === 0 && view !== "agenda" && (
        <p className="mt-3 text-sm text-[var(--muted)]">{canCreate ? "Nothing scheduled here yet — use “New event” or the + on a day." : "Nothing scheduled here."}</p>
      )}
      {draft && <EventDialog ws={ws} open onOpenChange={(o) => !o && setDraft(null)} draft={draft} onSaved={(e) => go({ event: e.id })} />}
      {openId && <EventDrawer key={openId} ws={ws} eventId={openId} onClose={() => go({ event: null })} />}
    </>
  );
}
