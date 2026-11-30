"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { addDays, eachDayOfInterval, format, isSameMonth, isToday, startOfDay } from "date-fns";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button, Card, cn } from "@aayama/ui";
import type { Project } from "@aayama/sdk";
import { ErrorState, LoadingRows, PageHeader, KiriEmpty, usePermission, type ModulePageProps, type WorkspaceInfo } from "@aayama/sdk";
import { calKeys, calendarApi, type CalendarEvent, type EventDetail } from "./api";
import {
  GRID_DAYS, VIEWS, browserTimeZone, eventsOn, isGridView, parseDateParam, parseView, rangeFor, step, timeLabel, titleFor,
  toDateParam, type View,
} from "./dates";
import { EventDialog, type EventDraft } from "./event-dialog";
import { EventDrawer } from "./event-drawer";
import { eventColor, useEventPermissions, useProjectsById, useReschedule } from "./hooks";
import { EventPeek, QuickCreate } from "./popovers";
import { TimeGrid, type AnchorRect, type SlotSelection } from "./time-grid";

export function useEventsInRange(ws: WorkspaceInfo, start: Date, end: Date, extra: { project_id?: string } = {}, keepPrevious = false) {
  const filters = { start: start.toISOString(), end: end.toISOString(), ...extra };
  return useQuery({
    queryKey: calKeys.range(ws.id, filters),
    queryFn: async () => (await calendarApi.list(ws.id, { ...filters, limit: 500 })).items,
    // paging through days/weeks keeps the grid on screen instead of flashing a skeleton
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  });
}

function EventPill({ e, onOpen, color }: { e: CalendarEvent; onOpen: (e: CalendarEvent, anchor: AnchorRect) => void; color: string }) {
  return (
    <button type="button" data-cal-event onClick={(ev) => { const el = ev.currentTarget; onOpen(e, () => el.getBoundingClientRect()); }}
      className={cn("flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        e.all_day ? "font-medium" : "hover:bg-[var(--surface-2)]", e.my_response === "declined" && "line-through opacity-60")}
      style={e.all_day ? { background: color, color: "var(--accent-fg)" } : undefined}
      aria-label={`${e.title || "(No title)"}, ${timeLabel(e)}${e.kind === "meeting" ? ", meeting" : ""}`}>
      {!e.all_day && <span className="size-2 shrink-0 rounded-full" style={{ background: color }} aria-hidden />}
      {!e.all_day && <span className="hidden shrink-0 tabular-nums text-[var(--muted)] sm:inline">{format(new Date(e.starts_at), "HH:mm")}</span>}
      <span className="truncate">{e.title || "(No title)"}</span>
    </button>
  );
}

function MonthView({ anchor, events, projects, selection, onOpen, onNew, onMore }: {
  anchor: Date; events: CalendarEvent[]; projects: Map<string, Project>; selection: SlotSelection | null;
  onOpen: (e: CalendarEvent, anchor: AnchorRect) => void; onNew?: (d: Date, anchor: AnchorRect) => void; onMore: (d: Date) => void;
}) {
  const { start, end } = rangeFor("month", anchor);
  const days = eachDayOfInterval({ start, end: addDays(end, -1) });
  return (
    <Card className="overflow-hidden" data-cal-surface>
      <div className="grid grid-cols-7 border-b border-[var(--border)] text-xs font-medium text-[var(--muted)]" aria-hidden>
        {days.slice(0, 7).map((d) => <div key={d.toISOString()} className="px-2 py-1.5"><span className="hidden sm:inline">{format(d, "EEE")}</span><span className="sm:hidden">{format(d, "EEEEE")}</span></div>)}
      </div>
      <ol className="grid grid-cols-7" aria-label={format(anchor, "MMMM yyyy")}>
        {days.map((d) => {
          const list = eventsOn(events, d);
          const selected = selection && selection.start < addDays(startOfDay(d), 1) && selection.end > startOfDay(d);
          return (
            <li key={d.toISOString()}
              onClick={(e) => { if (onNew && !(e.target as HTMLElement).closest("button")) { const el = e.currentTarget; onNew(d, () => el.getBoundingClientRect()); } }}
              className={cn("min-h-16 min-w-0 border-b border-r border-[var(--border)] p-1 sm:min-h-24", onNew && "cursor-pointer",
                !isSameMonth(d, anchor) && "bg-[var(--surface-2)]/40 text-[var(--muted)]", selected && "bg-[var(--accent-soft)]")}
              aria-label={`${format(d, "EEEE d MMMM")}: ${list.length} event${list.length === 1 ? "" : "s"}`}>
              <div className="mb-0.5 flex items-center justify-between">
                <button type="button" onClick={() => onMore(d)} aria-label={`Open ${format(d, "EEEE d MMMM")} in day view`}
                  className={cn("inline-flex size-6 items-center justify-center rounded-full text-xs hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    isToday(d) && "bg-[var(--accent)] font-semibold text-[var(--accent-fg)] hover:bg-[var(--accent)]")}>{format(d, "d")}</button>
                {onNew && (
                  <button type="button" onClick={(e) => { const el = e.currentTarget.closest("li") ?? e.currentTarget; onNew(d, () => el.getBoundingClientRect()); }}
                    aria-label={`New event on ${format(d, "d MMMM")}`}
                    className="rounded p-0.5 text-[var(--muted)] opacity-0 hover:bg-[var(--surface-2)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] [li:hover_&]:opacity-100">
                    <Plus className="size-3" />
                  </button>
                )}
              </div>
              <div className="grid gap-0.5">
                {list.slice(0, 3).map((e) => <EventPill key={e.id} e={e} onOpen={onOpen} color={eventColor(e, projects)} />)}
                {list.length > 3 && (
                  <button type="button" onClick={() => onMore(d)} className="justify-self-start rounded px-1 text-[10px] text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    +{list.length - 3} more
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/** Phones (< 640 px) default to the Day view. */
function useIsPhone() {
  return React.useSyncExternalStore(
    (cb) => { const m = window.matchMedia("(max-width: 639px)"); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => window.matchMedia("(max-width: 639px)").matches,
    () => false,
  );
}

type Popup =
  | { kind: "create"; id: number; sel: SlotSelection; anchor: AnchorRect; restore: HTMLElement | null }
  | { kind: "peek"; ev: CalendarEvent; anchor: AnchorRect; restore: HTMLElement | null };

/** The element to refocus when a popover closes: only keyboard-reached calendar controls (not stale focus). */
const activeEl = () => {
  const el = typeof document !== "undefined" ? document.activeElement : null;
  return el instanceof HTMLElement && el.closest("[data-cal-surface]") ? el : null;
};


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
  const isPhone = useIsPhone();
  const view = parseView(searchParams.get("view"), isPhone ? "day" : "month");
  const anchor = parseDateParam(searchParams.get("date"));
  const openId = searchParams.get("event");
  const canCreate = usePermission("event.create");
  const [draft, setDraft] = React.useState<EventDraft | null>(null);
  const [popup, setPopup] = React.useState<Popup | null>(null);
  const popupSeq = React.useRef(0);
  const [editing, setEditing] = React.useState<{ detail: EventDetail; etag: string | null } | null>(null);
  const { start, end } = rangeFor(view, anchor);
  const { data, isLoading, error, refetch } = useEventsInRange(ws, start, end, {}, true);
  const events = React.useMemo(() => data ?? [], [data]);
  const projects = useProjectsById(ws);
  const can = useEventPermissions(ws, events);
  const reschedule = useReschedule(ws);

  const go = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(patch)) { if (v === null) p.delete(k); else p.set(k, v); }
    router.replace(`/w/${ws.slug}/calendar${p.toString() ? `?${p}` : ""}`, { scroll: false });
  };
  const goView = (v: View) => go({ view: v });
  const move = (dir: 1 | -1) => go({ date: toDateParam(step(view, anchor, dir)) });
  const openFull = (id: string) => { setPopup(null); go({ event: id }); };
  const peek = (ev: CalendarEvent, a: AnchorRect) => setPopup({ kind: "peek", ev, anchor: a, restore: activeEl() });
  const select = (sel: SlotSelection, a: AnchorRect) => {
    if (!canCreate) return;
    popupSeq.current += 1;
    setPopup({ kind: "create", id: popupSeq.current, sel, anchor: a, restore: activeEl() });
  };
  const newInMonth = canCreate
    ? (d: Date, a: AnchorRect) => select({ start: startOfDay(d), end: addDays(startOfDay(d), 1), allDay: true }, a)
    : undefined;
  const dayView = (d: Date) => go({ view: "day", date: toDateParam(d) });

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (t && t.closest("input, textarea, select, [contenteditable=true], [role=dialog], [data-cal-grid-keys]")) return;
      if (e.altKey) {
        if (e.key === "ArrowLeft") move(-1);
        else if (e.key === "ArrowRight") move(1);
        return;
      }
      const k = e.key.toLowerCase();
      const v = VIEWS.find((x) => x.shortcut === k);
      if (v) { e.preventDefault(); goView(v.key); }
      else if (k === "t") { e.preventDefault(); go({ date: null }); }
      else if (k === "j" || k === "n" || e.key === "ArrowRight") { e.preventDefault(); move(1); }
      else if (k === "k" || k === "p" || e.key === "ArrowLeft") { e.preventDefault(); move(-1); }
      else if (k === "c" && canCreate) { e.preventDefault(); setDraft({}); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const grid = isGridView(view);
  const days = grid ? Array.from({ length: GRID_DAYS[view]! }, (_, i) => addDays(start, i)) : [];
  const selection = popup?.kind === "create" ? popup.sel : null;
  const empty = !isLoading && !error && events.length === 0;
  return (
    <>
      <PageHeader title="Calendar" icon="calendar" description={`Events and meetings · shown in ${browserTimeZone()}`}
        actions={canCreate && <Button onClick={() => setDraft({})} title="New event (C)"><Plus /> New event</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button variant="secondary" size="icon-sm" aria-label="Previous" title="Previous (K or ←)" onClick={() => move(-1)}><ChevronLeft /></Button>
          <Button variant="secondary" size="sm" onClick={() => go({ date: null })} title="Today (T)">Today</Button>
          <Button variant="secondary" size="icon-sm" aria-label="Next" title="Next (J or →)" onClick={() => move(1)}><ChevronRight /></Button>
        </div>
        <h2 className="min-w-0 truncate text-base font-semibold" aria-live="polite">{titleFor(view, anchor)}</h2>
        <div role="tablist" aria-label="Calendar view" className="ml-auto inline-flex max-w-full overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)] p-0.5">
          {VIEWS.map((v) => (
            <button key={v.key} role="tab" type="button" aria-selected={view === v.key} onClick={() => goView(v.key)}
              title={`${v.label} (${v.shortcut.toUpperCase()})`} aria-keyshortcuts={v.shortcut.toUpperCase()}
              className={cn("whitespace-nowrap rounded px-2.5 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] sm:px-3",
                v.key === "4days" && "hidden md:inline-block",
                view === v.key ? "bg-[var(--surface-2)] font-medium" : "text-[var(--muted)] hover:text-[var(--fg)]")}>
              <span className="sm:hidden">{v.short}</span><span className="hidden sm:inline">{v.label}</span>
            </button>
          ))}
        </div>
      </div>
      {isLoading ? <LoadingRows rows={6} /> : error ? <ErrorState error={error} retry={refetch} /> : (
        grid ? (
          <TimeGrid key={view} days={days} events={events} projects={projects} canCreate={canCreate}
            canEdit={(e) => can("event.update", e.project_id)} selection={selection}
            onSelect={select} onOpen={peek} onDayClick={dayView}
            onReschedule={(ev, s, en) => reschedule.mutate({ ev, start: s, end: en })} />
        ) : view === "month" ? (
          <MonthView anchor={anchor} events={events} projects={projects} selection={selection} onOpen={peek} onNew={newInMonth} onMore={dayView} />
        ) : (
          <AgendaList anchor={anchor} events={events} onOpen={(id) => go({ event: id })} empty={
            <KiriEmpty icon="calendar" title="Nothing scheduled in the next 30 days"
              description={canCreate ? "Add an event or a meeting, or type “Meeting with Ravi tomorrow 3pm” in the command palette (Ctrl K)." : "Events you're invited to will show up here."}
              action={canCreate ? <Button onClick={() => setDraft({})}><Plus /> New event</Button> : undefined} />
          } />
        )
      )}
      {empty && view !== "agenda" && (
        <p className="mt-3 text-sm text-[var(--muted)]">
          {canCreate
            ? grid ? "Nothing scheduled here yet — drag across the grid (or long-press on touch) to block out time." : "Nothing scheduled here yet — click a day to add an event."
            : "Nothing scheduled here."}
        </p>
      )}
      {!isLoading && !error && grid && canCreate && (
        <p className="sr-only">Keyboard: Tab to the time grid, use the arrow keys to pick a slot and press Enter to create an event. Shortcuts: D day, X 4 days, W week, M month, A agenda, T today, J or K next and previous.</p>
      )}
      {popup?.kind === "create" && (
        <QuickCreate key={popup.id} ws={ws} selection={popup.sel} anchor={popup.anchor} restoreFocus={popup.restore}
          onChange={(sel) => setPopup((p) => p && p.kind === "create" ? { ...p, sel } : p)}
          onClose={() => setPopup(null)}
          onMore={(d) => { setPopup(null); setDraft(d); }} />
      )}
      {popup?.kind === "peek" && (
        <EventPeek key={popup.ev.id} ws={ws} ev={events.find((e) => e.id === popup.ev.id) ?? popup.ev} anchor={popup.anchor} restoreFocus={popup.restore}
          projects={projects} canUpdate={can("event.update", popup.ev.project_id)} canDelete={can("event.delete", popup.ev.project_id)}
          onClose={() => setPopup(null)} onOpenFull={() => openFull(popup.ev.id)}
          onEdit={(detail, etag) => { setPopup(null); setEditing({ detail, etag }); }} />
      )}
      {draft && <EventDialog ws={ws} open onOpenChange={(o) => !o && setDraft(null)} draft={draft} onSaved={(e) => go({ event: e.id })} />}
      {editing && <EventDialog ws={ws} open onOpenChange={(o) => !o && setEditing(null)} existing={editing.detail} etag={editing.etag} />}
      {openId && <EventDrawer key={openId} ws={ws} eventId={openId} onClose={() => go({ event: null })} />}
    </>
  );
}
