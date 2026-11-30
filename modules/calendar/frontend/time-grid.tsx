"use client";
/**
 * Day / 4-day / Week time grid: 24h scroll, all-day row, "now" line, overlap columns, drag to create,
 * drag to move / resize (plain pointer events), long-press on touch, and a keyboard slot cursor.
 * Times are local to the viewer (the API stores UTC).
 */
import * as React from "react";
import { addDays, format, isToday, startOfDay } from "date-fns";
import { Users } from "lucide-react";
import { cn } from "@aayama/ui";
import type { Project } from "@aayama/sdk";
import type { CalendarEvent } from "./api";
import { eventsOn, timeLabel } from "./dates";
import {
  DAY_MINUTES, HOUR_PX, MIN_VISUAL_MINUTES, SLOT_MINUTES, atMinute, clamp, clickRange, daySegment, dragRange,
  formatMinutes, initialScrollMinutes, isDrag, layoutColumns, minuteOfDay, minutesToPx, moveBy, moveSlot, pxToMinutes,
  rangeLabel, resizeEnd, snapDelta, type DaySegment, type SlotPos,
} from "./grid-math";
import { eventColor } from "./hooks";

export interface SlotSelection { start: Date; end: Date; allDay: boolean }
/** Returns the on-screen rect a popover should anchor to (re-read on scroll/resize). */
export type AnchorRect = () => DOMRect;

type Drag =
  | { kind: "create"; pointerId: number; day: number; anchorMin: number; pointerMin: number; x0: number; y0: number; active: boolean; moved: boolean; touch: boolean }
  | { kind: "move" | "resize"; pointerId: number; ev: CalendarEvent; day: number; yc0: number; x0: number; y0: number; deltaMin: number; dayDelta: number; active: boolean; moved: boolean; touch: boolean };

const LONG_PRESS_MS = 450;
const GUTTER = "3.5rem";

/** Re-renders every minute, on the minute (for the "now" line). */
function useNow() {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const t = setTimeout(() => {
      setNow(new Date());
      interval = setInterval(() => setNow(new Date()), 60_000);
    }, 60_000 - (Date.now() % 60_000));
    return () => { clearTimeout(t); if (interval) clearInterval(interval); };
  }, []);
  return now;
}

export interface TimeGridProps {
  days: Date[];
  events: CalendarEvent[];
  projects: Map<string, Project>;
  canCreate: boolean;
  canEdit: (e: CalendarEvent) => boolean;
  /** The block being created (highlighted while the quick-create popover is open). */
  selection: SlotSelection | null;
  onSelect: (sel: SlotSelection, anchor: AnchorRect) => void;
  onOpen: (e: CalendarEvent, anchor: AnchorRect) => void;
  onReschedule: (e: CalendarEvent, start: Date, end: Date) => void;
  onDayClick?: (d: Date) => void;
}

export function TimeGrid(props: TimeGridProps) {
  const { days, events, projects, canCreate, canEdit, selection, onOpen, onDayClick } = props;
  const latest = React.useRef(props);
  latest.current = props;
  const now = useNow();
  const scroller = React.useRef<HTMLDivElement>(null);
  const header = React.useRef<HTMLDivElement>(null);
  const cols = React.useRef<(HTMLDivElement | null)[]>([]);
  const selRef = React.useRef<HTMLDivElement>(null);
  const cursorRef = React.useRef<HTMLButtonElement>(null);
  const dragRef = React.useRef<Drag | null>(null);
  const [drag, setDragState] = React.useState<Drag | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const suppressClick = React.useRef(false);
  const todayIdx = days.findIndex((d) => isToday(d));
  const [cursor, setCursor] = React.useState<SlotPos>(() => ({
    day: Math.max(0, todayIdx), slot: todayIdx >= 0 ? Math.floor(minuteOfDay(new Date()) / SLOT_MINUTES) : 18,
  }));
  const focusCursor = React.useRef(false);
  const cursorDay = clamp(cursor.day, 0, days.length - 1);

  const setDrag = (d: Drag | null) => { dragRef.current = d; setDragState(d); };

  // Start around 8am, or a little before "now" when today is visible. Only on mount, like a native app.
  React.useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = minutesToPx(initialScrollMinutes(todayIdx >= 0, new Date()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (focusCursor.current) { focusCursor.current = false; cursorRef.current?.focus(); }
  }, [cursor]);

  const colTop = (i: number) => cols.current[i]?.getBoundingClientRect().top ?? 0;
  const dayIndexAt = (x: number) => {
    const n = latest.current.days.length;
    for (let i = 0; i < n; i++) {
      const r = cols.current[i]?.getBoundingClientRect();
      if (r && x >= r.left && x < r.right) return i;
    }
    const first = cols.current[0]?.getBoundingClientRect();
    return first && x < first.left ? 0 : n - 1;
  };
  const selectionAnchor = (fallback: HTMLElement | null): AnchorRect =>
    () => (selRef.current ?? fallback ?? document.body).getBoundingClientRect();

  // Window-level tracking so a drag keeps working outside its column (and across days).
  React.useEffect(() => {
    const autoScroll = (y: number) => {
      const s = scroller.current;
      if (!s) return;
      const r = s.getBoundingClientRect();
      const top = r.top + (header.current?.offsetHeight ?? 0);
      if (y < top + 32) s.scrollBy(0, -16);
      else if (y > r.bottom - 32) s.scrollBy(0, 16);
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      const far = isDrag(e.clientX - d.x0, e.clientY - d.y0, d.touch ? 8 : 4);
      if (!d.active) {
        // touch: moving before the long-press fires means the user is scrolling
        if (d.touch) { if (far) { clearTimeout(timer.current); setDrag(null); } return; }
        if (!far) return;
      }
      autoScroll(e.clientY);
      const moved = d.moved || far;
      if (d.kind === "create") {
        setDrag({ ...d, active: true, moved, pointerMin: pxToMinutes(e.clientY - colTop(d.day)) });
      } else {
        const deltaMin = snapDelta(e.clientY - colTop(d.day) - d.yc0);
        const dayDelta = d.kind === "move" ? dayIndexAt(e.clientX) - d.day : 0;
        setDrag({ ...d, active: true, moved, deltaMin, dayDelta });
      }
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      clearTimeout(timer.current);
      setDrag(null);
      const p = latest.current;
      if (d.kind === "create") {
        const day = p.days[d.day];
        if (!day) return;
        const r = d.moved ? dragRange(d.anchorMin, d.pointerMin) : clickRange(d.anchorMin);
        p.onSelect({ start: atMinute(day, r.start), end: atMinute(day, r.end), allDay: false }, selectionAnchor(cols.current[d.day] ?? null));
        return;
      }
      if (!d.moved) return; // a click: the button's onClick opens the details
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      const s = new Date(d.ev.starts_at);
      const en = new Date(d.ev.ends_at);
      const next = d.kind === "move" ? moveBy(s, en, d.deltaMin, d.dayDelta) : { start: s, end: resizeEnd(s, en, d.deltaMin) };
      if (next.start.getTime() !== s.getTime() || next.end.getTime() !== en.getTime()) p.onReschedule(d.ev, next.start, next.end);
    };
    const onCancel = (e: PointerEvent) => {
      if (dragRef.current?.pointerId === e.pointerId) { clearTimeout(timer.current); setDrag(null); }
    };
    // Once a long-press has armed a touch drag, stop the page from scrolling under the finger.
    const onTouchMove = (e: TouchEvent) => { if (dragRef.current?.touch && dragRef.current.active) e.preventDefault(); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("touchmove", onTouchMove);
      clearTimeout(timer.current);
    };
  }, []);

  const begin = (d: Drag) => {
    setDrag(d);
    if (d.touch) {
      timer.current = setTimeout(() => {
        const cur = dragRef.current;
        if (cur && !cur.active) { setDrag({ ...cur, active: true }); navigator.vibrate?.(10); }
      }, LONG_PRESS_MS);
    }
  };

  const onColumnDown = (i: number) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canCreate || e.button !== 0 || (e.target as HTMLElement).closest("[data-cal-event]")) return;
    const touch = e.pointerType !== "mouse";
    if (!touch) e.preventDefault(); // no text selection while dragging
    const m = pxToMinutes(e.clientY - e.currentTarget.getBoundingClientRect().top);
    begin({ kind: "create", pointerId: e.pointerId, day: i, anchorMin: m, pointerMin: m, x0: e.clientX, y0: e.clientY, active: !touch, moved: false, touch });
  };

  const onEventDown = (i: number, ev: CalendarEvent) => (e: React.PointerEvent<HTMLElement>) => {
    if (!canEdit(ev) || e.button !== 0) return;
    e.stopPropagation();
    const touch = e.pointerType !== "mouse";
    if (!touch) e.preventDefault();
    const resize = !!(e.target as HTMLElement).closest("[data-resize]");
    begin({
      kind: resize ? "resize" : "move", pointerId: e.pointerId, ev, day: i, yc0: e.clientY - colTop(i),
      x0: e.clientX, y0: e.clientY, deltaMin: 0, dayDelta: 0, active: false, moved: false, touch,
    });
  };

  const onCursorKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const day = days[cursorDay];
      if (!day) return;
      const r = clickRange(cursor.slot * SLOT_MINUTES);
      const el = e.currentTarget;
      props.onSelect({ start: atMinute(day, r.start), end: atMinute(day, r.end), allDay: false }, selectionAnchor(el));
      return;
    }
    const next = moveSlot({ day: cursorDay, slot: cursor.slot }, e.key, days.length);
    if (next) { e.preventDefault(); focusCursor.current = true; setCursor(next); }
  };

  // ---- previews
  const preview = drag && drag.kind !== "create" && drag.moved ? (() => {
    const s = new Date(drag.ev.starts_at);
    const en = new Date(drag.ev.ends_at);
    return drag.kind === "move" ? moveBy(s, en, drag.deltaMin, drag.dayDelta) : { start: s, end: resizeEnd(s, en, drag.deltaMin) };
  })() : null;
  const draggingId = preview && drag && drag.kind !== "create" ? drag.ev.id : null;

  const timed = events.filter((e) => !e.all_day);
  const template = { gridTemplateColumns: `${GUTTER} repeat(${days.length}, minmax(0, 1fr))` };
  const dayLabel = (d: Date) => format(d, "EEEE d MMMM");

  return (
    <div ref={scroller} role="region" data-cal-surface aria-label={days.length === 1 ? `Day view, ${dayLabel(days[0]!)}` : `Time grid, ${days.length} days`}
      className={cn("relative h-[calc(100dvh-13rem)] min-h-96 select-none overflow-auto rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] [-webkit-touch-callout:none]",
        drag?.active && drag.kind !== "create" && "cursor-grabbing")}
      onContextMenu={(e) => { if (dragRef.current?.touch) e.preventDefault(); }}>
      {/* sticky header: weekday/date + all-day row */}
      <div ref={header} className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="grid" style={template}>
          <div aria-hidden />
          {days.map((d) => {
            const today = isToday(d);
            const label = (
              <>
                <span className={cn("text-[11px] font-medium uppercase tracking-wide", today ? "text-[var(--accent-strong)]" : "text-[var(--muted)]")}>{format(d, days.length > 4 ? "EEE" : "EEEE")}</span>
                <span className={cn("inline-flex size-8 items-center justify-center rounded-full text-base tabular-nums", today ? "bg-[var(--accent)] font-semibold text-[var(--accent-fg)]" : "text-[var(--fg)]")}>{format(d, "d")}</span>
              </>
            );
            return (
              <div key={d.toISOString()} className="flex min-w-0 flex-col items-center gap-0.5 border-l border-[var(--border)] py-1.5" aria-current={today ? "date" : undefined}>
                {onDayClick && days.length > 1 ? (
                  <button type="button" onClick={() => onDayClick(d)} aria-label={`${dayLabel(d)}${today ? " (today)" : ""} — open day view`}
                    className="flex flex-col items-center gap-0.5 rounded-[var(--radius-md)] px-2 hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">{label}</button>
                ) : <div className="flex flex-col items-center gap-0.5" aria-label={dayLabel(d)}>{label}</div>}
              </div>
            );
          })}
        </div>
        <div className="grid border-t border-[var(--border)]" style={template}>
          <div className="flex items-center justify-end pr-2 text-[10px] text-[var(--muted)]">All day</div>
          {days.map((d) => {
            const list = eventsOn(events, d).filter((e) => e.all_day);
            const selected = selection?.allDay && selection.start < addDays(startOfDay(d), 1) && selection.end > startOfDay(d);
            const newAllDay = (el: HTMLElement) => props.onSelect({ start: startOfDay(d), end: addDays(startOfDay(d), 1), allDay: true }, () => el.getBoundingClientRect());
            return (
              <div key={d.toISOString()} className={cn("group/allday relative flex min-h-7 min-w-0 flex-col gap-0.5 border-l border-[var(--border)] p-0.5", canCreate && "cursor-pointer")}
                onClick={(e) => { if (canCreate && e.target === e.currentTarget) newAllDay(e.currentTarget); }}>
                {selected && (
                  <div className="truncate rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-xs text-[var(--accent-strong)]">(No title)</div>
                )}
                {list.map((e) => (
                  <button key={e.id} type="button" data-cal-event
                    onClick={(ev) => { const el = ev.currentTarget; onOpen(e, () => el.getBoundingClientRect()); }}
                    aria-label={`${e.title || "(No title)"}, all day${e.kind === "meeting" ? ", meeting" : ""}`}
                    style={{ background: eventColor(e, projects), color: "var(--accent-fg)" }}
                    className="w-full truncate rounded-[var(--radius-sm)] px-1.5 py-0.5 text-left text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    {e.title || "(No title)"}
                  </button>
                ))}
                {canCreate && (
                  <button type="button" onClick={(e) => newAllDay(e.currentTarget.parentElement ?? e.currentTarget)}
                    className="sr-only focus-visible:not-sr-only focus-visible:rounded focus-visible:px-1 focus-visible:text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    Add an all-day event on {dayLabel(d)}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* body */}
      <div className="grid" style={template}>
        <div className="relative" style={{ height: minutesToPx(DAY_MINUTES) }} aria-hidden>
          {Array.from({ length: 23 }, (_, h) => (
            <span key={h} className="absolute right-2 -translate-y-1/2 text-[10px] tabular-nums text-[var(--muted)]" style={{ top: (h + 1) * HOUR_PX }}>
              {formatMinutes((h + 1) * 60)}
            </span>
          ))}
        </div>
        {days.map((d, i) => {
          const placed = layoutColumns(
            timed.map((e) => ({ e, seg: daySegment(new Date(e.starts_at), new Date(e.ends_at), d) }))
              .filter((x): x is { e: CalendarEvent; seg: DaySegment } => !!x.seg)
              .map((x) => ({ ...x, start: x.seg.start, end: x.seg.end })),
          );
          const live = drag?.kind === "create" && drag.day === i && drag.active
            ? (drag.moved ? dragRange(drag.anchorMin, drag.pointerMin) : dragRange(drag.anchorMin, drag.anchorMin)) : null;
          const kept = !live && !(drag?.kind === "create" && drag.active) && selection && !selection.allDay
            ? daySegment(selection.start, selection.end, d) : null;
          const block = live ?? kept;
          const ghost = preview ? daySegment(preview.start, preview.end, d) : null;
          const draggedEvent = drag && drag.kind !== "create" ? drag.ev : null;
          const today = isToday(d);
          return (
            <div key={d.toISOString()} ref={(el) => { cols.current[i] = el; }} role="group" aria-label={dayLabel(d)}
              onPointerDown={onColumnDown(i)}
              className={cn("relative border-l border-[var(--border)]", today && "bg-[color-mix(in_srgb,var(--accent)_4%,transparent)]")}
              style={{
                height: minutesToPx(DAY_MINUTES),
                backgroundImage: `linear-gradient(to bottom, var(--border) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--border) 45%, transparent) 1px, transparent 1px)`,
                backgroundSize: `100% ${HOUR_PX}px, 100% ${HOUR_PX / 2}px`,
              }}>
              {placed.map(({ item: { e, seg }, col, cols: n, span }) => {
                const editable = canEdit(e);
                const color = eventColor(e, projects);
                const minutes = seg.end - seg.start;
                const tall = minutes >= 45;
                const startLabel = seg.startsBefore ? format(new Date(e.starts_at), "d MMM HH:mm") : formatMinutes(seg.start);
                return (
                  <button key={e.id} type="button" data-cal-event
                    onPointerDown={onEventDown(i, e)}
                    onClick={(ev) => { if (suppressClick.current) return; const el = ev.currentTarget; onOpen(e, () => el.getBoundingClientRect()); }}
                    aria-label={`${e.title || "(No title)"}, ${timeLabel(e)}${e.kind === "meeting" ? ", meeting" : ""}${e.project_id && projects.get(e.project_id) ? `, ${projects.get(e.project_id)!.name}` : ""}`}
                    className={cn(
                      "absolute z-10 flex flex-col overflow-hidden rounded-[var(--radius-sm)] border-l-[3px] px-1.5 py-0.5 text-left text-xs leading-tight text-[var(--fg)] shadow-sm ring-1 ring-[var(--surface)] focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      editable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                      draggingId === e.id && "opacity-40",
                      e.my_response === "declined" && "line-through opacity-60",
                    )}
                    style={{
                      top: minutesToPx(seg.start),
                      height: Math.max(minutesToPx(minutes), minutesToPx(MIN_VISUAL_MINUTES)) - 1,
                      left: `calc(${(col / n) * 100}% + 2px)`,
                      width: `calc(${(span / n) * 100}% - 4px)`,
                      backgroundColor: `color-mix(in srgb, ${color} 22%, var(--surface))`,
                      borderLeftColor: color,
                    }}>
                    {tall ? (
                      <>
                        <span className="flex min-w-0 items-center gap-1 font-medium">
                          {e.kind === "meeting" && <Users className="size-3 shrink-0" aria-hidden />}
                          <span className="truncate">{e.title || "(No title)"}</span>
                        </span>
                        <span className="truncate tabular-nums text-[var(--muted)]">{startLabel} – {seg.endsAfter ? format(new Date(e.ends_at), "d MMM HH:mm") : formatMinutes(seg.end)}</span>
                      </>
                    ) : (
                      <span className="truncate"><span className="font-medium">{e.title || "(No title)"}</span><span className="text-[var(--muted)]">, {startLabel}</span></span>
                    )}
                    {editable && !seg.endsAfter && <span data-resize aria-hidden className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize" />}
                  </button>
                );
              })}

              {ghost && draggedEvent && (
                <div aria-hidden className="pointer-events-none absolute inset-x-0.5 z-20 overflow-hidden rounded-[var(--radius-sm)] border-l-[3px] px-1.5 py-0.5 text-xs leading-tight text-[var(--fg)] shadow-md"
                  style={{
                    top: minutesToPx(ghost.start), height: Math.max(minutesToPx(ghost.end - ghost.start), minutesToPx(MIN_VISUAL_MINUTES)) - 1,
                    backgroundColor: `color-mix(in srgb, ${eventColor(draggedEvent, projects)} 35%, var(--surface))`, borderLeftColor: eventColor(draggedEvent, projects),
                  }}>
                  <span className="block truncate font-medium">{draggedEvent.title || "(No title)"}</span>
                  <span className="block truncate tabular-nums">{rangeLabel(ghost.start, ghost.end)}</span>
                </div>
              )}

              {block && (
                <div ref={selRef} aria-hidden className="pointer-events-none absolute inset-x-0.5 z-20 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_22%,var(--surface))] px-1.5 py-0.5 text-xs leading-tight text-[var(--accent-strong)] shadow-md"
                  style={{ top: minutesToPx(block.start), height: Math.max(minutesToPx(block.end - block.start), minutesToPx(MIN_VISUAL_MINUTES)) - 1 }}>
                  <span className="block truncate font-medium">(No title)</span>
                  <span className="block truncate tabular-nums">{rangeLabel(block.start, block.end)}</span>
                </div>
              )}

              {today && (
                <div aria-hidden className="pointer-events-none absolute inset-x-0 z-20 h-0.5 bg-[var(--danger)]" style={{ top: minutesToPx(minuteOfDay(now)) }}>
                  <span className="absolute -left-1.5 -top-[5px] size-3 rounded-full bg-[var(--danger)]" />
                </div>
              )}

              {canCreate && i === cursorDay && (
                <button key={`${i}-${cursor.slot}`} ref={cursorRef} type="button" data-cal-grid-keys
                  onKeyDown={onCursorKey}
                  aria-label={`${dayLabel(d)}, ${rangeLabel(cursor.slot * SLOT_MINUTES, cursor.slot * SLOT_MINUTES + SLOT_MINUTES)}. Arrow keys move, Enter creates an event.`}
                  className="pointer-events-none absolute inset-x-0.5 z-20 rounded-[var(--radius-sm)] opacity-0 outline-none focus-visible:bg-[var(--accent-soft)] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                  style={{ top: minutesToPx(cursor.slot * SLOT_MINUTES), height: HOUR_PX / 2 }} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
