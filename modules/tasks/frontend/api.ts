import { api, type PersonRef } from "@aayama/sdk";

export type Status = "todo" | "in_progress" | "blocked" | "done";
export type Priority = "low" | "medium" | "high" | "urgent";

export interface Label { id: string; name: string; color: string }

export interface Task {
  id: string;
  workspace_id: string;
  project_id: string | null;
  project_name: string | null;
  project_slug: string | null;
  milestone_id: string | null;
  milestone_title: string | null;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  due_date: string | null;
  assignee: PersonRef | null;
  assigner: PersonRef | null;
  assigned_at: string | null;
  accepted_at: string | null;
  started_at: string | null;
  blocked_reason: string | null;
  position: number;
  completed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  labels: Label[];
  subtasks_total: number;
  subtasks_done: number;
  comment_count: number;
  path: string;
}

export interface Subtask { id: string; task_id: string; title: string; done: boolean; position: number }
export interface DepRef { id: string; title: string; status: Status }
export interface TaskDetail extends Task { subtasks: Subtask[]; blocked_by: DepRef[]; blocking: DepRef[] }
export interface TaskPage { items: Task[]; next_cursor: string | null }

export interface Milestone {
  id: string; workspace_id: string; project_id: string; project_name: string | null; project_slug: string | null;
  title: string; description: string; due_date: string | null; completed_at: string | null;
  total: number; done: number; percent: number;
}

export interface TaskFilters {
  status?: string;
  assignee?: string;
  assigned_by?: string;
  project_id?: string;
  milestone_id?: string;
  priority?: string;
  label?: string;
  q?: string;
  due?: string;
  open?: boolean;
  sort?: "position" | "due";
}

export const STATUSES: { key: Status; label: string }[] = [
  { key: "todo", label: "To do" },
  { key: "in_progress", label: "In progress" },
  { key: "blocked", label: "Blocked" },
  { key: "done", label: "Done" },
];
export const STATUS_LABEL: Record<Status, string> = { todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done" };
export const PRIORITY_LABEL: Record<Priority, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };
export const PRIORITY_TONE = { low: "neutral", medium: "neutral", high: "warning", urgent: "danger" } as const;
export const STATUS_TONE = { todo: "neutral", in_progress: "accent", blocked: "danger", done: "success" } as const;

export type TaskAction = "start" | "pause" | "block" | "done" | "reopen";

export type ActivityKind =
  | "created" | "assigned" | "accepted" | "status" | "priority" | "due_date" | "title" | "milestone" | "comment" | "time_logged";

export interface Activity {
  id: string;
  kind: ActivityKind;
  actor: PersonRef | null;
  from_value: string | null;
  to_value: string | null;
  note: string;
  data: Record<string, unknown>;
  created_at: string;
}

export interface TeamMember {
  user: PersonRef;
  role: string | null;
  todo: number;
  in_progress: number;
  blocked: number;
  done: number;
  done_this_week: number;
  open: number;
  overdue: number;
  not_accepted: number;
  last_activity_at: string | null;
  current_task: { id: string; title: string; started_at: string | null; path: string } | null;
}

export interface TeamSummary {
  project_id: string;
  can_view_all: boolean;
  week_start: string;
  unassigned_open: number;
  members: TeamMember[];
}

/** Worklogs module public API (used only when that module is enabled). */
export interface WorklogTotals { project_id: string; minutes: number; billable_minutes: number; members: { user: PersonRef; minutes: number }[] }

const base = (ws: string) => `/workspaces/${ws}`;

/** Query keys: ['workspace', wsId, 'tasks', ...] — invalidating ['workspace', wsId, 'tasks'] refreshes every view. */
export const tk = {
  all: (ws: string) => ["workspace", ws, "tasks"] as const,
  list: (ws: string, f: TaskFilters) => ["workspace", ws, "tasks", "list", f] as const,
  detail: (ws: string, id: string) => ["workspace", ws, "tasks", "detail", id] as const,
  comments: (ws: string, id: string) => ["workspace", ws, "tasks", "comments", id] as const,
  milestones: (ws: string, projectId?: string) => ["workspace", ws, "tasks", "milestones", projectId ?? null] as const,
  assignees: (ws: string, projectId?: string | null) => ["workspace", ws, "tasks", "assignees", projectId ?? null] as const,
  labels: (ws: string) => ["workspace", ws, "tasks", "labels"] as const,
  /** Nested under the comments key so posting a comment (CommentThread invalidates that key) refreshes history. */
  activity: (ws: string, id: string) => ["workspace", ws, "tasks", "comments", id, "history"] as const,
  team: (ws: string, projectId: string) => ["workspace", ws, "tasks", "team", projectId] as const,
  mine: (ws: string) => ["workspace", ws, "tasks", "mine"] as const,
  /** Under the worklogs key so logging time anywhere refreshes the drawer total. */
  taskTime: (ws: string, id: string) => ["workspace", ws, "worklogs", "task-total", id] as const,
  teamTime: (ws: string, projectId: string, from: string) => ["workspace", ws, "worklogs", "team-total", projectId, from] as const,
};

export const tasksApi = {
  page: (ws: string, f: TaskFilters, cursor?: string, limit = 200) =>
    api.get<TaskPage>(`${base(ws)}/tasks`, { query: { ...f, open: f.open ? true : undefined, cursor, limit } }),
  /** Every matching task (follows cursors). Boards need the full column set. */
  all: async (ws: string, f: TaskFilters, max = 1000) => {
    const out: Task[] = [];
    let cursor: string | undefined;
    do {
      const p = await tasksApi.page(ws, f, cursor);
      out.push(...p.items);
      cursor = p.next_cursor ?? undefined;
    } while (cursor && out.length < max);
    return out;
  },
  get: (ws: string, id: string) => api.raw<TaskDetail>("GET", `${base(ws)}/tasks/${id}`),
  create: (ws: string, body: Record<string, unknown>, idempotencyKey: string) =>
    api.post<Task>(`${base(ws)}/tasks`, body, { idempotencyKey }),
  update: (ws: string, id: string, body: Record<string, unknown>, etag?: string | null) =>
    api.raw<Task>("PATCH", `${base(ws)}/tasks/${id}`, { body, etag }),
  move: (ws: string, id: string, body: { status: Status; after_id?: string | null; before_id?: string | null }) =>
    api.post<Task>(`${base(ws)}/tasks/${id}/move`, body),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/tasks/${id}`),
  addSubtask: (ws: string, id: string, title: string) => api.post<Subtask>(`${base(ws)}/tasks/${id}/subtasks`, { title }),
  updateSubtask: (ws: string, id: string, sid: string, body: Partial<Subtask>) =>
    api.patch<Subtask>(`${base(ws)}/tasks/${id}/subtasks/${sid}`, body),
  removeSubtask: (ws: string, id: string, sid: string) => api.del(`${base(ws)}/tasks/${id}/subtasks/${sid}`),
  addDependency: (ws: string, id: string, blocker_id: string) => api.post<TaskDetail>(`${base(ws)}/tasks/${id}/dependencies`, { blocker_id }),
  removeDependency: (ws: string, id: string, blocker: string) => api.del(`${base(ws)}/tasks/${id}/dependencies/${blocker}`),
  assignees: (ws: string, projectId?: string | null) =>
    api.get<(PersonRef & { email?: string })[]>(`${base(ws)}/task-assignees`, { query: { project_id: projectId ?? undefined } }),
  labels: (ws: string) => api.get<Label[]>(`${base(ws)}/task-labels`),
  milestones: (ws: string, projectId?: string) => api.get<Milestone[]>(`${base(ws)}/milestones`, { query: { project_id: projectId } }),
  createMilestone: (ws: string, body: Record<string, unknown>, idempotencyKey: string) =>
    api.post<Milestone>(`${base(ws)}/milestones`, body, { idempotencyKey }),
  updateMilestone: (ws: string, id: string, body: Record<string, unknown>) => api.patch<Milestone>(`${base(ws)}/milestones/${id}`, body),
  removeMilestone: (ws: string, id: string) => api.del(`${base(ws)}/milestones/${id}`),
  action: (ws: string, id: string, action: TaskAction, reason = "") =>
    api.post<Task>(`${base(ws)}/tasks/${id}/actions/${action}`, { reason }),
  accept: (ws: string, id: string) => api.post<Task>(`${base(ws)}/tasks/${id}/accept`, {}),
  activity: (ws: string, id: string) => api.get<Activity[]>(`${base(ws)}/tasks/${id}/activity`),
  bulk: (ws: string, body: { task_ids: string[]; assignee_id?: string | null; status?: Status; priority?: Priority }) =>
    api.post<{ items: Task[] }>(`${base(ws)}/tasks/bulk`, body),
  team: (ws: string, projectId: string) => api.get<TeamSummary>(`${base(ws)}/projects/${projectId}/task-team`),
  // Worklogs public HTTP API — read totals / log time against a task without importing that module.
  taskMinutes: async (ws: string, id: string) =>
    (await api.get<{ total_minutes: number }>(`${base(ws)}/worklogs`, { query: { task_id: id, limit: 1 } })).total_minutes,
  logTime: (ws: string, body: { task_id: string; work_date: string; minutes: number; note?: string }, idempotencyKey: string) =>
    api.post(`${base(ws)}/worklogs`, body, { idempotencyKey }),
  teamMinutes: (ws: string, projectId: string, from: string, to: string) =>
    api.get<WorklogTotals>(`${base(ws)}/worklog-totals`, { query: { project_id: projectId, from, to } }),
};

export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/** "My tasks" order: earliest due first (no due date last), then priority. */
export function byDueThenPriority(a: Task, b: Task) {
  const da = a.due_date ?? "9999-12-31";
  const db = b.due_date ?? "9999-12-31";
  return da < db ? -1 : da > db ? 1 : PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
}

export function formatMinutes(min: number) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

export function timeAgo(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function commentsEndpoint(ws: string, id: string) {
  return `${base(ws)}/tasks/${id}/comments`;
}

/** Local-date ISO string (yyyy-mm-dd) without UTC drift. */
export function isoDate(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function dueState(task: Pick<Task, "due_date" | "status">): "overdue" | "today" | "soon" | null {
  if (!task.due_date || task.status === "done") return null;
  const today = isoDate(new Date());
  if (task.due_date < today) return "overdue";
  if (task.due_date === today) return "today";
  const week = new Date();
  week.setDate(week.getDate() + 7);
  return task.due_date <= isoDate(week) ? "soon" : null;
}

export function formatDue(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
}
