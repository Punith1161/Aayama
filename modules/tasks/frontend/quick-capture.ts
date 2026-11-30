import { api, newIdempotencyKey, type QuickCaptureProvider } from "@aayama/sdk";
import { formatDue, isoDate, tasksApi, type Priority } from "./api";

export interface ParsedTask {
  title: string;
  due_date: string | null;
  priority: Priority | null;
  labels: string[];
  assignToMe: boolean;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PRIORITIES: Record<string, Priority> = {
  low: "low", medium: "medium", med: "medium", high: "high", urgent: "urgent", "1": "urgent", "2": "high", "3": "medium", "4": "low",
};

function addDays(d: Date, n: number) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

/** The next occurrence of `dow` strictly after today ("monday" and "next monday" both mean the coming one). */
function nextWeekday(now: Date, dow: number) {
  const delta = (dow - now.getDay() + 7) % 7;
  return addDays(now, delta === 0 ? 7 : delta);
}

/**
 * Parse "Call bank tomorrow !high #finance @me" →
 * {title: "Call bank", due_date: <tomorrow>, priority: "high", labels: ["finance"], assignToMe: true}.
 * Understands: today, tomorrow, (next) <weekday>, (on) 12 Dec / Dec 12, in N days, !priority, #label, @me.
 */
export function parseTask(input: string, now = new Date()): ParsedTask {
  let text = ` ${input.trim().replace(/^(task|todo)\s*:\s*/i, "")} `;
  let due: Date | null = null;
  let priority: Priority | null = null;
  const labels: string[] = [];
  let assignToMe = false;

  text = text.replace(/\s!(\w+)(?=\s)/g, (m, p: string) => {
    const v = PRIORITIES[p.toLowerCase()];
    if (!v) return m;
    priority = v;
    return " ";
  });
  text = text.replace(/\s#([\p{L}\p{N}_-]+)(?=\s)/gu, (_m, l: string) => { labels.push(l); return " "; });
  text = text.replace(/\s@me(?=\s)/gi, () => { assignToMe = true; return " "; });

  const take = (re: RegExp, fn: (m: RegExpMatchArray) => Date | null) => {
    if (due) return;
    const m = text.match(re);
    if (!m) return;
    const d = fn(m);
    if (d) { due = d; text = text.replace(m[0], " "); }
  };
  take(/\s(?:due\s+)?today(?=\s)/i, () => addDays(now, 0));
  take(/\s(?:due\s+)?tomorrow(?=\s)/i, () => addDays(now, 1));
  take(/\s(?:due\s+)?in\s+(\d{1,3})\s+days?(?=\s)/i, (m) => addDays(now, Number(m[1])));
  take(/\s(?:due\s+|on\s+)?(?:next\s+)?(sun|mon|tue|wed|thu|fri|sat)(?:day|s|sday|nesday|rsday|urday)?(?=\s)/i, (m) => {
    const dow = WEEKDAYS.findIndex((w) => w.startsWith(m[1]!.toLowerCase()));
    if (dow < 0) return null;
    return nextWeekday(now, dow);
  });
  const monthDate = (day: number, mon: string, year?: string) => {
    const mi = MONTHS.indexOf(mon.toLowerCase().slice(0, 3));
    if (mi < 0 || day < 1 || day > 31) return null;
    let d = new Date(year ? Number(year) : now.getFullYear(), mi, day);
    if (!year && d < addDays(now, 0)) d = new Date(now.getFullYear() + 1, mi, day);
    return d;
  };
  take(/\s(?:due\s+|on\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})(?:\s+(\d{4}))?(?=\s)/i, (m) => monthDate(Number(m[1]), m[2]!, m[3]));
  take(/\s(?:due\s+|on\s+)?([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?(?=\s)/i, (m) => monthDate(Number(m[2]), m[1]!, m[3]));

  const title = text.replace(/\s+/g, " ").trim();
  return { title, due_date: due ? isoDate(due) : null, priority, labels, assignToMe };
}

export function describeTask(p: ParsedTask): string {
  const bits = [`Task: ${p.title || "…"}`];
  if (p.due_date) bits.push(`due ${formatDue(p.due_date)}`);
  if (p.priority) bits.push(p.priority);
  if (p.labels.length) bits.push(p.labels.map((l) => `#${l}`).join(" "));
  if (p.assignToMe) bits.push("assigned to me");
  return bits.join(" · ");
}

export const taskCapture: QuickCaptureProvider = {
  id: "tasks.capture",
  label: "Task",
  match: (text) => {
    if (!text.trim()) return 0;
    if (/^(task|todo)\s*:/i.test(text)) return 0.95;
    const p = parseTask(text);
    if (!p.title) return 0;
    return p.due_date || p.priority || p.labels.length || p.assignToMe ? 0.7 : 0.4;
  },
  preview: (text) => describeTask(parseTask(text)),
  run: async (text, { workspace }) => {
    const p = parseTask(text);
    if (!p.title) throw new Error("A task needs a title");
    let assignee_id: string | undefined;
    if (p.assignToMe) {
      assignee_id = (await api.get<{ user: { id: string } }>("/me")).user.id;
    }
    const t = await tasksApi.create(workspace.id, {
      title: p.title, due_date: p.due_date ?? undefined, priority: p.priority ?? undefined, labels: p.labels, assignee_id,
    }, newIdempotencyKey());
    return { href: `/w/${workspace.slug}/${t.path}`, message: `Task “${t.title}” created` };
  },
};
