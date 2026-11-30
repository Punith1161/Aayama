/**
 * Pure helpers for the Day / Week time grid: slot snapping, drag-range math, overlap column layout,
 * move/resize arithmetic and keyboard slot navigation. No React, no DOM — unit tested in grid-math.test.ts.
 * Minutes are "minutes since local midnight" of the day being drawn (0‥1440).
 */
import { addDays, addMinutes, startOfDay } from "date-fns";

export const DAY_MINUTES = 1440;
/** Pointer drags snap to this many minutes. */
export const SNAP_MINUTES = 15;
/** Keyboard cursor / hour-label grid granularity. */
export const SLOT_MINUTES = 30;
export const SLOTS_PER_DAY = DAY_MINUTES / SLOT_MINUTES;
export const HOUR_PX = 48;
/** Events shorter than this still render (and lay out) as if they were this long. */
export const MIN_VISUAL_MINUTES = 20;
/** Default length of a block created by a plain click/tap. */
export const CLICK_MINUTES = 60;

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const floorTo = (m: number, step = SNAP_MINUTES) => Math.floor(m / step) * step;
export const roundTo = (m: number, step = SNAP_MINUTES) => Math.round(m / step) * step;

export const minutesToPx = (m: number, hourPx = HOUR_PX) => (m / 60) * hourPx;
export const pxToMinutes = (y: number, hourPx = HOUR_PX) => clamp((y / hourPx) * 60, 0, DAY_MINUTES);

/** Local wall-clock minute of `d` (DST-safe: uses the clock, not elapsed time since midnight). */
export const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();
/** `day` at local minute `m` (m may overflow/underflow; the Date constructor rolls days). */
export const atMinute = (day: Date, m: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m);

export function formatMinutes(m: number): string {
  const v = ((m % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
}
export const rangeLabel = (start: number, end: number) => `${formatMinutes(start)} – ${formatMinutes(end)}`;

export interface MinuteRange { start: number; end: number }

/**
 * The block selected by dragging from `anchor` to `pointer` (both raw minutes). Both ends snap to the
 * slot they fall in, so the slot under the pointer is always included and the block is ≥ one step.
 */
export function dragRange(anchor: number, pointer: number, step = SNAP_MINUTES): MinuteRange {
  const a = clamp(floorTo(anchor, step), 0, DAY_MINUTES - step);
  const p = clamp(floorTo(pointer, step), 0, DAY_MINUTES - step);
  return p >= a ? { start: a, end: p + step } : { start: p, end: a + step };
}

/** A plain click/tap: a `duration` block starting at the half-hour slot clicked, kept inside the day. */
export function clickRange(at: number, duration = CLICK_MINUTES, slot = SLOT_MINUTES): MinuteRange {
  const start = clamp(floorTo(at, slot), 0, DAY_MINUTES - slot);
  return { start, end: Math.min(DAY_MINUTES, start + duration) };
}

/** Did the pointer move far enough to count as a drag rather than a click? */
export const isDrag = (dx: number, dy: number, threshold = 4) => Math.hypot(dx, dy) >= threshold;

export interface DaySegment extends MinuteRange { startsBefore: boolean; endsAfter: boolean }

/** The part of a timed event that falls on local day `day`, in minutes; null when it isn't on that day. */
export function daySegment(startsAt: Date, endsAt: Date, day: Date): DaySegment | null {
  const ds = startOfDay(day);
  const de = addDays(ds, 1);
  const s = startsAt.getTime();
  const e = endsAt.getTime();
  const zeroLength = e <= s;
  if (s >= de.getTime()) return null;
  if (zeroLength ? s < ds.getTime() : e <= ds.getTime()) return null;
  const startsBefore = s < ds.getTime();
  const start = startsBefore ? 0 : minuteOfDay(startsAt);
  const end = e >= de.getTime() ? DAY_MINUTES : Math.max(start, minuteOfDay(endsAt));
  return { start, end, startsBefore, endsAfter: e > de.getTime() };
}

export interface Placed<T> {
  item: T;
  /** 0-based column inside its overlap cluster. */
  col: number;
  /** Number of columns in the cluster. */
  cols: number;
  /** How many columns (from `col` rightwards) this event may widen into without hitting another one. */
  span: number;
}

/**
 * Side-by-side layout for overlapping events of one day (the classic calendar algorithm):
 * events are grouped into clusters of transitively overlapping items, each cluster is packed into the
 * fewest columns greedily, and every event then widens to the right over columns that are free for
 * its whole duration.
 */
export function layoutColumns<T extends MinuteRange>(items: T[], minMinutes = MIN_VISUAL_MINUTES): Placed<T>[] {
  const visEnd = (r: MinuteRange) => Math.max(r.end, r.start + minMinutes);
  const sorted = [...items].sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: Placed<T>[] = [];
  let cluster: { item: T; col: number }[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    const cols = colEnds.length;
    for (const c of cluster) {
      let span = 1;
      for (let k = c.col + 1; k < cols; k++) {
        const blocked = cluster.some((o) => o.col === k && o.item.start < visEnd(c.item) && c.item.start < visEnd(o.item));
        if (blocked) break;
        span++;
      }
      out.push({ item: c.item, col: c.col, cols, span });
    }
    cluster = [];
    colEnds = [];
    clusterEnd = -Infinity;
  };

  for (const it of sorted) {
    if (cluster.length && it.start >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= it.start);
    if (col === -1) { col = colEnds.length; colEnds.push(visEnd(it)); } else colEnds[col] = visEnd(it);
    cluster.push({ item: it, col });
    clusterEnd = Math.max(clusterEnd, visEnd(it));
  }
  if (cluster.length) flush();
  return out;
}

/** Pixel offset → minutes delta snapped to `step` (rounding, so small jitters stay at 0). */
export const snapDelta = (dyPx: number, hourPx = HOUR_PX, step = SNAP_MINUTES) => roundTo((dyPx / hourPx) * 60, step) || 0;

/**
 * Moving an event by `deltaMin` minutes and `dayDelta` days: the new start snaps to the grid and the
 * duration is preserved exactly.
 */
export function moveBy(start: Date, end: Date, deltaMin: number, dayDelta: number, step = SNAP_MINUTES): { start: Date; end: Date } {
  if (!deltaMin && !dayDelta) return { start, end };
  const base = addDays(start, dayDelta);
  const ns = deltaMin ? atMinute(base, roundTo(minuteOfDay(start) + deltaMin, step)) : base;
  return { start: ns, end: new Date(ns.getTime() + (end.getTime() - start.getTime())) };
}

/** Dragging the bottom edge: the new end snaps to the grid and stays at least `step` after the start. */
export function resizeEnd(start: Date, end: Date, deltaMin: number, step = SNAP_MINUTES): Date {
  if (!deltaMin) return end;
  const raw = addMinutes(end, deltaMin);
  const snapped = atMinute(raw, roundTo(minuteOfDay(raw), step));
  const min = addMinutes(start, step);
  return snapped < min ? min : snapped;
}

export interface SlotPos { day: number; slot: number }

/** Arrow-key navigation of the focused slot (↑↓ = 30 min, ←→ = a day, Home/End = start/end of the day). */
export function moveSlot(cur: SlotPos, key: string, dayCount: number, slots = SLOTS_PER_DAY): SlotPos | null {
  switch (key) {
    case "ArrowUp": return { ...cur, slot: Math.max(0, cur.slot - 1) };
    case "ArrowDown": return { ...cur, slot: Math.min(slots - 1, cur.slot + 1) };
    case "ArrowLeft": return { ...cur, day: Math.max(0, cur.day - 1) };
    case "ArrowRight": return { ...cur, day: Math.min(dayCount - 1, cur.day + 1) };
    case "PageUp": return { ...cur, slot: Math.max(0, cur.slot - 4) };
    case "PageDown": return { ...cur, slot: Math.min(slots - 1, cur.slot + 4) };
    case "Home": return { ...cur, slot: 0 };
    case "End": return { ...cur, slot: slots - 1 };
    default: return null;
  }
}

/** Where to scroll the grid on open: 2h before "now" when today is visible, otherwise ~8am. */
export function initialScrollMinutes(showsToday: boolean, now: Date): number {
  return showsToday ? clamp(minuteOfDay(now) - 120, 0, DAY_MINUTES - 8 * 60) : 7.5 * 60;
}
