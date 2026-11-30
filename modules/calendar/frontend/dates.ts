/** Date helpers. Everything is stored in UTC and displayed in the browser's timezone. */
import {
  addDays, addMonths, addWeeks, endOfMonth, endOfWeek, format, isValid, parseISO, startOfDay, startOfMonth, startOfWeek,
} from "date-fns";
import type { CalendarEvent } from "./api";

export type View = "day" | "4days" | "week" | "month" | "agenda";
/** `shortcut` is the single-key accelerator handled by the calendar page. */
export const VIEWS: { key: View; label: string; short: string; shortcut: string }[] = [
  { key: "day", label: "Day", short: "D", shortcut: "d" },
  { key: "4days", label: "4 days", short: "4D", shortcut: "x" },
  { key: "week", label: "Week", short: "W", shortcut: "w" },
  { key: "month", label: "Month", short: "M", shortcut: "m" },
  { key: "agenda", label: "Agenda", short: "A", shortcut: "a" },
];
/** Views drawn on the hourly time grid, and how many days each shows. */
export const GRID_DAYS: Partial<Record<View, number>> = { day: 1, "4days": 4, week: 7 };
export const isGridView = (v: View) => GRID_DAYS[v] !== undefined;
export const WEEK_START = 1 as const; // Monday
export const AGENDA_DAYS = 30;

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function parseView(v: string | null, fallback: View = "month"): View {
  return VIEWS.some((x) => x.key === v) ? (v as View) : fallback;
}

/** `?date=2026-12-01` as a local date; falls back to today. */
export function parseDateParam(v: string | null): Date {
  if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = parseISO(v);
    if (isValid(d)) return d;
  }
  return startOfDay(new Date());
}

export const toDateParam = (d: Date) => format(d, "yyyy-MM-dd");

/** The visible window for a view: [start, end). */
export function rangeFor(view: View, anchor: Date): { start: Date; end: Date } {
  if (view === "month") {
    return {
      start: startOfWeek(startOfMonth(anchor), { weekStartsOn: WEEK_START }),
      end: addDays(endOfWeek(endOfMonth(anchor), { weekStartsOn: WEEK_START }), 1),
    };
  }
  if (view === "week") {
    const start = startOfWeek(anchor, { weekStartsOn: WEEK_START });
    return { start, end: addDays(start, 7) };
  }
  if (view === "day" || view === "4days") {
    const start = startOfDay(anchor);
    return { start, end: addDays(start, GRID_DAYS[view]!) };
  }
  const start = startOfDay(anchor);
  return { start, end: addDays(start, AGENDA_DAYS) };
}

export function step(view: View, anchor: Date, dir: 1 | -1): Date {
  if (view === "month") return startOfMonth(addMonths(anchor, dir));
  if (view === "week") return addWeeks(anchor, dir);
  if (view === "day" || view === "4days") return addDays(anchor, dir * GRID_DAYS[view]!);
  return addDays(anchor, dir * AGENDA_DAYS);
}

export function titleFor(view: View, anchor: Date): string {
  if (view === "month") return format(anchor, "MMMM yyyy");
  if (view === "day") return format(anchor, "EEEE, d MMMM yyyy");
  const { start, end } = rangeFor(view, anchor);
  const last = addDays(end, -1);
  return `${format(start, start.getFullYear() === last.getFullYear() ? "d MMM" : "d MMM yyyy")} – ${format(last, "d MMM yyyy")}`;
}

/** Does the event overlap the local day `day`? (zero-length events count on their start day) */
export function onDay(e: CalendarEvent, day: Date): boolean {
  const s = new Date(e.starts_at).getTime();
  const en = new Date(e.ends_at).getTime();
  const ds = startOfDay(day).getTime();
  const de = addDays(startOfDay(day), 1).getTime();
  if (e.all_day) {
    // all-day events are stored as UTC instants of local midnights; compare by local date
    return s < de && (en > ds || s >= ds);
  }
  return s < de && (en > ds || (en === s && s >= ds));
}

export function eventsOn(events: CalendarEvent[], day: Date): CalendarEvent[] {
  return events.filter((e) => onDay(e, day)).sort((a, b) => Number(b.all_day) - Number(a.all_day) || a.starts_at.localeCompare(b.starts_at));
}

export function timeLabel(e: CalendarEvent): string {
  if (e.all_day) return "All day";
  return `${format(new Date(e.starts_at), "HH:mm")}–${format(new Date(e.ends_at), "HH:mm")}`;
}

export function whenLabel(e: CalendarEvent): string {
  const s = new Date(e.starts_at);
  if (e.all_day) {
    const last = addDays(new Date(e.ends_at), -1);
    return last > s ? `${format(s, "EEE d MMM")} – ${format(last, "EEE d MMM yyyy")} · All day` : `${format(s, "EEE d MMM yyyy")} · All day`;
  }
  return `${format(s, "EEE d MMM yyyy")} · ${timeLabel(e)}`;
}

// ---- form <-> API conversions (local inputs → UTC ISO strings)
export function localInputs(iso: string) {
  const d = new Date(iso);
  return { date: format(d, "yyyy-MM-dd"), time: format(d, "HH:mm") };
}

export function toIso(date: string, time: string): string {
  return new Date(`${date}T${time || "00:00"}:00`).toISOString();
}

export function allDayRange(startDate: string, endDate: string) {
  const start = new Date(`${startDate}T00:00:00`);
  const lastDay = new Date(`${(endDate || startDate)}T00:00:00`);
  return { starts_at: start.toISOString(), ends_at: addDays(lastDay < start ? start : lastDay, 1).toISOString() };
}
