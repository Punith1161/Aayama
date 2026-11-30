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
};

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
