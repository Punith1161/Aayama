import { api, type PersonRef } from "@aayama/sdk";

export interface Worklog {
  id: string;
  workspace_id: string;
  user: PersonRef;
  task_id: string | null;
  task_title: string | null;
  project_id: string | null;
  project_name: string | null;
  work_date: string;
  minutes: number;
  note: string;
  billable: boolean;
  created_at: string;
  updated_at: string;
}
export interface WorklogPage { items: Worklog[]; next_cursor: string | null; total_minutes: number }
export interface ProjectTotals {
  project_id: string; minutes: number; billable_minutes: number;
  members: { user: PersonRef; minutes: number; billable_minutes: number }[];
}
export interface WorklogQuery { user?: string; project_id?: string; task_id?: string; from?: string; to?: string }

const base = (ws: string) => `/workspaces/${ws}`;

export const wk = {
  all: (ws: string) => ["workspace", ws, "worklogs"] as const,
  list: (ws: string, q: WorklogQuery) => ["workspace", ws, "worklogs", "list", q] as const,
  totals: (ws: string, projectId: string, range: { from?: string; to?: string }) => ["workspace", ws, "worklogs", "totals", projectId, range] as const,
};

export const worklogsApi = {
  list: async (ws: string, q: WorklogQuery) => {
    const items: Worklog[] = [];
    let cursor: string | undefined;
    let total = 0;
    do {
      const p = await api.get<WorklogPage>(`${base(ws)}/worklogs`, { query: { ...q, cursor, limit: 500 } });
      items.push(...p.items);
      total = p.total_minutes;
      cursor = p.next_cursor ?? undefined;
    } while (cursor && items.length < 2000);
    return { items, total_minutes: total };
  },
  create: (ws: string, body: Record<string, unknown>, idempotencyKey: string) =>
    api.post<Worklog>(`${base(ws)}/worklogs`, body, { idempotencyKey }),
  update: (ws: string, id: string, body: Record<string, unknown>) => api.patch<Worklog>(`${base(ws)}/worklogs/${id}`, body),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/worklogs/${id}`),
  totals: (ws: string, projectId: string, range: { from?: string; to?: string }) =>
    api.get<ProjectTotals>(`${base(ws)}/worklog-totals`, { query: { project_id: projectId, ...range } }),
};

// --- Work log (diary) ---------------------------------------------------------------------------

export interface DiaryEntry {
  id: string;
  workspace_id: string;
  user: PersonRef;
  project_id: string | null;
  project_name: string | null;
  task_id: string | null;
  task_title: string | null;
  log_date: string;
  body: string;
  minutes: number | null;
  created_at: string;
  updated_at: string;
}
export interface DiaryPage { items: DiaryEntry[]; next_cursor: string | null }
export interface DiaryQuery { user?: string; project_id?: string; task_id?: string; from?: string; to?: string }
export interface DiarySummary {
  date_from: string; date_to: string; total_entries: number; total_minutes: number;
  days: { date: string; entries: number; minutes: number }[];
}
export interface DiaryDay { date: string; entries: DiaryEntry[]; entry_minutes: number; activity: Worklog[]; activity_minutes: number }
export interface DiaryInput { log_date?: string; body?: string; minutes?: number | null; project_id?: string | null; task_id?: string | null }

export const dk = {
  all: (ws: string) => ["workspace", ws, "worklogs", "diary"] as const,
  list: (ws: string, q: DiaryQuery) => ["workspace", ws, "worklogs", "diary", "list", q] as const,
  summary: (ws: string, q: DiaryQuery) => ["workspace", ws, "worklogs", "diary", "summary", q] as const,
  day: (ws: string, day: string) => ["workspace", ws, "worklogs", "diary", "day", day] as const,
};

export const diaryApi = {
  list: async (ws: string, q: DiaryQuery) => {
    const items: DiaryEntry[] = [];
    let cursor: string | undefined;
    do {
      const p = await api.get<DiaryPage>(`${base(ws)}/diary-entries`, { query: { ...q, cursor, limit: 500 } });
      items.push(...p.items);
      cursor = p.next_cursor ?? undefined;
    } while (cursor && items.length < 2000);
    return items;
  },
  summary: (ws: string, q: DiaryQuery & { from: string; to: string }) =>
    api.get<DiarySummary>(`${base(ws)}/diary-summary`, { query: { ...q } }),
  day: (ws: string, day: string) => api.get<DiaryDay>(`${base(ws)}/diary-days/${day}`),
  create: (ws: string, body: DiaryInput, idempotencyKey: string) =>
    api.post<DiaryEntry>(`${base(ws)}/diary-entries`, body, { idempotencyKey }),
  update: (ws: string, id: string, body: DiaryInput) => api.patch<DiaryEntry>(`${base(ws)}/diary-entries/${id}`, body),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/diary-entries/${id}`),
};

export function isoDate(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function parseIso(s: string) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/** Monday of the week containing `d`. */
export function weekStart(d: Date) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

export function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export function fmtMinutes(min: number) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** "1h30", "1.5h", "90m", "90", "1:30" → minutes (null if unparseable). */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d+):(\d{1,2})$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = s.match(/^(\d+(?:\.\d+)?)h(?:(\d{1,2})m?)?$/))) return Math.round(Number(m[1]) * 60) + Number(m[2] ?? 0);
  if ((m = s.match(/^(\d+)m?$/))) return Number(m[1]);
  return null;
}

// --- Project blockers ---------------------------------------------------------------------------

export type BlockerCategory = "client" | "internal" | "vendor" | "technical" | "other";
export const BLOCKER_CATEGORIES: { value: BlockerCategory; label: string }[] = [
  { value: "client", label: "Waiting on client" },
  { value: "internal", label: "Internal / approval" },
  { value: "vendor", label: "Vendor / third party" },
  { value: "technical", label: "Technical" },
  { value: "other", label: "Other" },
];

export interface Blocker {
  id: string;
  workspace_id: string;
  project_id: string;
  title: string;
  category: BlockerCategory;
  details: string | null;
  started_on: string;
  resolved_on: string | null;
  pauses_work: boolean;
  status: "open" | "resolved";
  days: number;
  raised_by: PersonRef;
  resolved_by: PersonRef | null;
  created_at: string;
  updated_at: string;
}
export interface BlockerSummary { open: number; resolved: number; paused_days: number; open_paused_days: number; longest_days: number }
export interface BlockerList { items: Blocker[]; summary: BlockerSummary }
export interface BlockerInput {
  project_id?: string; title?: string; category?: BlockerCategory; details?: string | null;
  started_on?: string; resolved_on?: string | null; pauses_work?: boolean;
}

export const bk = {
  all: (ws: string) => ["workspace", ws, "worklogs", "blockers"] as const,
  list: (ws: string, projectId: string) => ["workspace", ws, "worklogs", "blockers", projectId] as const,
};

export const blockersApi = {
  list: (ws: string, projectId: string) => api.get<BlockerList>(`${base(ws)}/blockers`, { query: { project_id: projectId } }),
  create: (ws: string, body: BlockerInput, idempotencyKey: string) =>
    api.post<Blocker>(`${base(ws)}/blockers`, body, { idempotencyKey }),
  update: (ws: string, id: string, body: BlockerInput) => api.patch<Blocker>(`${base(ws)}/blockers/${id}`, body),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/blockers/${id}`),
};
