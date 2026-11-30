import { api, type PersonRef, type Project } from "@aayama/sdk";

export interface ProjectMember { user_id: string; role: string; email: string; display_name: string; avatar_url: string | null }

export const projectsApi = {
  list: (ws: string, status?: string) => api.get<Project[]>(`/workspaces/${ws}/projects`, { query: { status } }),
  bySlug: (ws: string, slug: string) => api.raw<Project & { redirected: boolean }>("GET", `/workspaces/${ws}/projects/by-slug/${slug}`),
  create: (ws: string, body: Record<string, unknown>, idem: string) => api.post<Project>(`/workspaces/${ws}/projects`, body, { idempotencyKey: idem }),
  update: (ws: string, id: string, body: Record<string, unknown>, etag?: string | null) => api.raw<Project>("PATCH", `/workspaces/${ws}/projects/${id}`, { body, etag }),
  remove: (ws: string, id: string) => api.del(`/workspaces/${ws}/projects/${id}`),
  members: (ws: string, id: string) => api.get<ProjectMember[]>(`/workspaces/${ws}/projects/${id}/members`),
  addMember: (ws: string, id: string, user_id: string, role: string) => api.post<ProjectMember[]>(`/workspaces/${ws}/projects/${id}/members`, { user_id, role }),
  removeMember: (ws: string, id: string, user_id: string) => api.del(`/workspaces/${ws}/projects/${id}/members/${user_id}`),
  transfer: (ws: string, id: string, user_id: string) => api.put<Project>(`/workspaces/${ws}/projects/${id}/owner`, { user_id }),
  wsMembers: (ws: string) => api.get<(PersonRef & { user_id: string; role: string })[]>(`/workspaces/${ws}/members`),
};

export const STATUS_LABEL: Record<Project["status"], string> = {
  planning: "Planning", active: "Active", on_hold: "On hold", completed: "Completed", archived: "Archived",
};
export const STATUS_TONE = { planning: "neutral", active: "accent", on_hold: "warning", completed: "success", archived: "neutral" } as const;
