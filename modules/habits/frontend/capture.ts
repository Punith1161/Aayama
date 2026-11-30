import type { QuickCaptureProvider } from "@aayama/sdk";
import { habitsApi, knownHabitNames, localToday } from "./api";

/** "drank 500ml", "drank 2 glasses", "1.5 l water" → millilitres. */
export function parseWater(text: string): number | null {
  const t = text.toLowerCase();
  if (!/\b(drank|drink|water)\b|\d\s*(ml|l|litres?|liters?)\b/.test(t)) return null;
  let m = /(\d+(?:\.\d+)?)\s*(ml|millilit(?:re|er)s?)\b/.exec(t);
  if (m) return Math.round(Number(m[1]));
  m = /(\d+(?:\.\d+)?)\s*(l|litres?|liters?)\b/.exec(t);
  if (m) return Math.round(Number(m[1]) * 1000);
  m = /(\d+)\s*(glass|glasses|cups?)\b/.exec(t);
  if (m) return Number(m[1]) * 250;
  if (/\b(a|one) (glass|cup)\b/.test(t)) return 250;
  return null;
}

/** "read 20 pages" → 20. */
export function parsePages(text: string): number | null {
  const m = /\bread\s+(\d{1,4})\s*(pages?|pg|p)\b/i.exec(text);
  return m ? Number(m[1]) : null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** "did workout" / "done: meditation" → best matching habit name, if any. */
export function matchHabit(text: string, names: string[]): string | null {
  const m = /^\s*(did|done|completed|finished|checked)\b[:\s-]*(.+)$/i.exec(text);
  const target = norm(m ? m[2]! : text);
  if (!target) return null;
  const exact = names.find((n) => norm(n) === target);
  if (exact) return exact;
  if (!m) return null;
  return names.find((n) => norm(n).includes(target) || target.includes(norm(n))) ?? null;
}

export const waterCapture: QuickCaptureProvider = {
  id: "habits.water",
  label: "Water",
  match: (text) => (parseWater(text) ? 0.85 : 0),
  preview: (text) => `Log ${parseWater(text) ?? 0} ml of water · today`,
  run: async (text, { workspace }) => {
    const ml = parseWater(text);
    if (!ml || ml <= 0 || ml > 5000) throw new Error("Try “drank 500ml”");
    const w = await habitsApi.addWater(workspace.id, ml);
    return { href: `/w/${workspace.slug}/habits`, message: `Water: ${w.ml} / ${w.goal_ml} ml today` };
  },
};

export const readingCapture: QuickCaptureProvider = {
  id: "habits.reading",
  label: "Reading",
  match: (text) => (parsePages(text) ? 0.85 : 0),
  preview: (text) => `Log ${parsePages(text) ?? 0} pages on your current book · today`,
  run: async (text, { workspace }) => {
    const pages = parsePages(text);
    if (!pages) throw new Error("Try “read 20 pages”");
    const b = await habitsApi.read(workspace.id, "current", pages);
    return { href: `/w/${workspace.slug}/habits`, message: `${b.title}: ${b.progress_percent}% read` };
  },
};

export const habitCapture: QuickCaptureProvider = {
  id: "habits.check_in",
  label: "Habit",
  match: (text) => {
    if (matchHabit(text, knownHabitNames())) return 0.8;
    return /^\s*(did|done|completed)\s+\S/i.test(text) ? 0.4 : 0;
  },
  preview: (text) => {
    const name = matchHabit(text, knownHabitNames());
    return name ? `Check in “${name}” for today` : "Check in a habit for today";
  },
  run: async (text, { workspace }) => {
    const list = await habitsApi.list(workspace.id, 7);
    const name = matchHabit(text, list.items.map((h) => h.name));
    const habit = list.items.find((h) => h.name === name);
    if (!habit) throw new Error("No habit with that name — add it on the Habits page first");
    const res = await habitsApi.checkIn(workspace.id, habit.id, localToday());
    const streak = res.habit.current_streak;
    return { href: `/w/${workspace.slug}/habits`, message: `${habit.name} done${streak > 1 ? ` · ${streak}-${res.habit.streak_unit} streak` : ""}` };
  },
};
