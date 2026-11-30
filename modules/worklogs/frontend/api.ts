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
