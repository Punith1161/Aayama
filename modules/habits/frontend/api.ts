import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, toast, type WorkspaceInfo } from "@aayama/sdk";

export interface Habit {
  id: string; name: string; icon: string; color: string; cadence: "daily" | "weekly"; target_per_period: number;
  archived_at: string | null; logs: Record<string, number>; current_streak: number; best_streak: number;
  streak_unit: "day" | "week"; period_progress: number; done_today: boolean; due_today: boolean;
}
export interface HabitList { today: string; items: Habit[] }
export interface CheckInResult { habit: Habit; created: boolean; milestones: number[] }
export interface Water { log_date: string; ml: number; goal_ml: number; percent: number; history: { log_date: string; ml: number }[] }
export interface Book {
  id: string; title: string; author: string; total_pages: number | null; status: "reading" | "finished" | "want";
  pages_read: number; progress_percent: number; last_read_on: string | null;
}
export interface Goal { id: string; title: string; target_date: string | null; progress_percent: number; notes: string }

const base = (ws: string) => `/workspaces/${ws}/habits`;

/** The browser's calendar date (YYYY-MM-DD); the API accepts it within ±1 day of the workspace date. */
export function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function lastDays(today: string, n: number): string[] {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return Array.from({ length: n }, (_, i) => {
    const x = new Date(y, m - 1, d - (n - 1 - i));
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  });
}

export const habitsApi = {
  list: (ws: string, days = 30, archived = false) => api.get<HabitList>(base(ws), { query: { days, today: localToday(), archived } }),
  create: (ws: string, body: Record<string, unknown>) => api.post<Habit>(base(ws), body),
  update: (ws: string, id: string, body: Record<string, unknown>) => api.patch<Habit>(`${base(ws)}/${id}`, body),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/${id}`),
  checkIn: (ws: string, id: string, date: string, count = 1) =>
    api.put<CheckInResult>(`${base(ws)}/${id}/check-ins/${date}`, { count }, { query: { today: localToday() } }),
  undo: (ws: string, id: string, date: string) => api.del<Habit>(`${base(ws)}/${id}/check-ins/${date}`, undefined, { query: { today: localToday() } }),
  water: (ws: string) => api.get<Water>(`${base(ws)}/water`, { query: { on: localToday() } }),
  addWater: (ws: string, ml: number) => api.post<Water>(`${base(ws)}/water`, { ml, log_date: localToday() }),
  setGoal: (ws: string, water_goal_ml: number) => api.put<Water>(`${base(ws)}/settings`, { water_goal_ml }),
  books: (ws: string) => api.get<Book[]>(`${base(ws)}/books`),
  createBook: (ws: string, body: Record<string, unknown>) => api.post<Book>(`${base(ws)}/books`, body),
  updateBook: (ws: string, id: string, body: Record<string, unknown>) => api.patch<Book>(`${base(ws)}/books/${id}`, body),
  removeBook: (ws: string, id: string) => api.del(`${base(ws)}/books/${id}`),
  read: (ws: string, id: string | "current", pages: number) => api.post<Book>(`${base(ws)}/books/${id}/sessions`, { pages, read_on: localToday() }),
  goals: (ws: string) => api.get<Goal[]>(`${base(ws)}/learning-goals`),
  createGoal: (ws: string, body: Record<string, unknown>) => api.post<Goal>(`${base(ws)}/learning-goals`, body),
  updateGoal: (ws: string, id: string, body: Record<string, unknown>) => api.patch<Goal>(`${base(ws)}/learning-goals/${id}`, body),
  removeGoal: (ws: string, id: string) => api.del(`${base(ws)}/learning-goals/${id}`),
};

export const hk = {
  all: (ws: string) => ["workspace", ws, "habits"] as const,
  list: (ws: string, days: number) => ["workspace", ws, "habits", "list", { days }] as const,
  water: (ws: string) => ["workspace", ws, "habits", "water"] as const,
  books: (ws: string) => ["workspace", ws, "habits", "books"] as const,
  goals: (ws: string) => ["workspace", ws, "habits", "goals"] as const,
};

/** Habit names seen most recently; quick-capture `match` is synchronous and uses this cache. */
let knownHabits: { wsId: string; names: string[] } = { wsId: "", names: [] };
export const knownHabitNames = () => knownHabits.names;

export function useHabits(ws: WorkspaceInfo, days = 30) {
  return useQuery({
    queryKey: hk.list(ws.id, days),
    queryFn: async () => {
      const out = await habitsApi.list(ws.id, days);
      knownHabits = { wsId: ws.id, names: out.items.map((h) => h.name) };
      return out;
    },
  });
}

/** Check-in toggle with optimistic update and rollback (§13). */
export function useToggleCheckIn(ws: WorkspaceInfo) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ habit, date, done }: { habit: Habit; date: string; done: boolean }) =>
      done ? habitsApi.undo(ws.id, habit.id, date).then(() => null) : habitsApi.checkIn(ws.id, habit.id, date),
    onMutate: async ({ habit, date, done }) => {
      await qc.cancelQueries({ queryKey: hk.all(ws.id) });
      const snapshots = qc.getQueriesData<HabitList>({ queryKey: ["workspace", ws.id, "habits", "list"] });
      for (const [key, data] of snapshots) {
        if (!data) continue;
        qc.setQueryData<HabitList>(key, {
          ...data,
          items: data.items.map((h) => {
            if (h.id !== habit.id) return h;
            const logs = { ...h.logs };
            if (done) delete logs[date]; else logs[date] = 1;
            const isToday = date === data.today;
            return { ...h, logs, done_today: isToday ? !done : h.done_today, due_today: isToday ? done : h.due_today };
          }),
        });
      }
      return { snapshots };
    },
    onError: (_e, _v, ctx) => {
      for (const [key, data] of ctx?.snapshots ?? []) qc.setQueryData(key, data);
      toast.error("Couldn't save that check-in");
    },
    onSuccess: (res) => {
      if (res?.milestones.length) toast.success(`${res.milestones.at(-1)}-${res.habit.streak_unit} streak on ${res.habit.name}!`);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: hk.all(ws.id) }),
  });
}
