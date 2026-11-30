/**
 * Quick-capture parser: "Meeting with Ravi tomorrow 3pm", "Dentist on 12 Dec 10:30".
 * Pure and deterministic (pass `now` in tests). Times are interpreted in the browser's timezone.
 */
import { addDays, format } from "date-fns";

export interface ParsedEvent {
  title: string;
  kind: "event" | "meeting";
  start: Date;
  allDay: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const MEETING_RE = /\b(meeting|meet|call|sync|stand-?up|1:1|one-on-one|interview|review|catch[- ]?up)\b/i;

function monthIndex(word: string) {
  return MONTHS.indexOf(word.slice(0, 3).toLowerCase());
}

interface Hit { index: number; length: number }

function strip(text: string, hits: Hit[]) {
  let out = text;
  for (const h of [...hits].sort((a, b) => b.index - a.index)) out = out.slice(0, h.index) + " " + out.slice(h.index + h.length);
  return out
    .replace(/\s+/g, " ")
    .replace(/\s+\b(on|at|from|by)\b\s*$/i, "")
    .replace(/\s+\b(on|at|from|by)\b(?=\s+\b(on|at|from|by)\b)/gi, "")
    .replace(/[\s,·-]+$/, "")
    .replace(/^[\s,·-]+/, "")
    .trim();
}

export function parseEvent(input: string, now: Date = new Date()): ParsedEvent | null {
  const text = input.trim();
  if (!text || /^(note|idea|todo|task)\s*:/i.test(text)) return null;
  const hits: Hit[] = [];
  let day: Date | null = null;

  // ---- date
  const rel = /\b(today|tonight|tomorrow|tmrw|day after tomorrow)\b/i.exec(text);
  const dm = new RegExp(`\\b(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\b(?:,?\\s+(\\d{4}))?`, "i").exec(text);
  const md = new RegExp(`\\b(?:on\\s+)?${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "i").exec(text);
  const wd = /\b(?:on\s+|next\s+|this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)\b/i.exec(text);
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (iso) {
    day = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    hits.push({ index: iso.index, length: iso[0].length });
  } else if (dm || md) {
    const m = (dm ?? md)!;
    const dayNum = Number(dm ? m[1] : m[2]);
    const mon = monthIndex(dm ? m[2]! : m[1]!);
    const year = m[3] ? Number(m[3]) : now.getFullYear();
    let d = new Date(year, mon, dayNum);
    if (!m[3] && d < today) d = new Date(year + 1, mon, dayNum);
    if (d.getMonth() !== mon) return null; // 31 Feb etc.
    day = d;
    hits.push({ index: m.index, length: m[0].length });
  } else if (rel) {
    const w = rel[1]!.toLowerCase();
    day = w.startsWith("day after") ? addDays(today, 2) : w.startsWith("tom") || w === "tmrw" ? addDays(today, 1) : today;
    hits.push({ index: rel.index, length: rel[0].length });
  } else if (wd) {
    const target = DAYS.findIndex((d) => d.startsWith(wd[1]!.toLowerCase().slice(0, 3)));
    let diff = (target - today.getDay() + 7) % 7;
    if (diff === 0) diff = 7; // "friday" said on a Friday means next week
    day = addDays(today, diff);
    hits.push({ index: wd.index, length: wd[0].length });
  }

  // ---- time (12h "3pm", "3:30 pm", 24h "15:00" / "10:30", "at 9")
  let hours: number | null = null;
  let minutes = 0;
  const t12 = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text);
  const t24 = /\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text);
  const tAt = /\bat\s+(\d{1,2})\b(?!\s*(?:st|nd|rd|th|\w))/i.exec(text);
  if (t12) {
    hours = Number(t12[1]) % 12 + (t12[3]!.toLowerCase() === "pm" ? 12 : 0);
    minutes = Number(t12[2] ?? 0);
    hits.push({ index: t12.index, length: t12[0].length });
  } else if (t24) {
    hours = Number(t24[1]);
    minutes = Number(t24[2]);
    hits.push({ index: t24.index, length: t24[0].length });
  } else if (tAt && Number(tAt[1]) <= 23) {
    const h = Number(tAt[1]);
    hours = h >= 1 && h <= 7 ? h + 12 : h; // "at 3" in a work context means 3pm
    hits.push({ index: tAt.index, length: tAt[0].length });
  }
  if (hours !== null && (hours > 23 || minutes > 59)) return null;
  if (!day && hours === null) return null;

  const title = strip(text, hits);
  if (!title) return null;
  let start: Date;
  if (!day) {
    start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours!, minutes);
    if (start < now) start = addDays(start, 1);
  } else {
    start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours ?? 0, minutes);
  }
  return { title: title.charAt(0).toUpperCase() + title.slice(1), kind: MEETING_RE.test(title) ? "meeting" : "event", start, allDay: hours === null };
}

export function describeParsed(p: ParsedEvent) {
  return `${p.kind === "meeting" ? "Meeting" : "Event"}: ${p.title} · ${format(p.start, p.allDay ? "EEE d MMM" : "EEE d MMM HH:mm")}`;
}
