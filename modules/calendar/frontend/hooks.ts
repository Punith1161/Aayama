"use client";
import * as React from "react";
import { useMutation, useQueries, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError, api, toast, type Project, type WorkspaceInfo } from "@aayama/sdk";
import { calKeys, calendarApi, type CalendarEvent } from "./api";

interface PermissionsPayload { capabilities: string[] }

const permissionsQuery = (wsId: string, projectId: string | null) => ({
  // Same key and request as the SDK's usePermissions, so the cache is shared.
  queryKey: ["workspace", wsId, "permissions", projectId] as const,
  queryFn: () => api.get<PermissionsPayload>(`/workspaces/${wsId}/permissions`, { query: { project_id: projectId ?? undefined } }),
  staleTime: 60_000,
});

/**
 * `can(capability, projectId)` for every project that appears in `events` (UI hint only — the API
 * re-checks). Returns false while loading, so drag handles appear only once rights are known.
 */
export function useEventPermissions(ws: WorkspaceInfo, events: CalendarEvent[]) {
  const projectIds = React.useMemo(
    () => [...new Set(events.map((e) => e.project_id).filter((p): p is string => !!p))].sort(),
    [events],
  );
  const wsPerms = useQuery(permissionsQuery(ws.id, null));
  const projectPerms = useQueries({ queries: projectIds.map((p) => permissionsQuery(ws.id, p)) });
  const byProject = new Map<string, string[]>();
  projectIds.forEach((p, i) => { const caps = projectPerms[i]?.data?.capabilities; if (caps) byProject.set(p, caps); });
  const wsCaps = wsPerms.data?.capabilities;
  return (cap: string, projectId: string | null) =>
    !!(projectId ? byProject.get(projectId) : wsCaps)?.includes(cap);
}

/** id → project (for colours and names); empty when the Projects module is off. */
export function useProjectsById(ws: WorkspaceInfo) {
  const enabled = ws.modules.includes("projects");
  const { data } = useQuery({
    queryKey: ["workspace", ws.id, "projects", { status: "" }],
    queryFn: () => api.get<Project[]>(`/workspaces/${ws.id}/projects`),
    enabled,
    staleTime: 60_000,
  });
  return React.useMemo(() => new Map((data ?? []).map((p) => [p.id, p])), [data]);
}

/** CSS colour for an event: its project's colour, otherwise the accent token. */
export const eventColor = (e: Pick<CalendarEvent, "project_id">, projects: Map<string, Project>) =>
  (e.project_id && projects.get(e.project_id)?.color) || "var(--accent)";

/**
 * Optimistic move/resize: patches every cached range list immediately, PATCHes with the ETag the list
 * returned (If-Match), and rolls back on error (412 = someone else changed it → refetch).
 */
export function useReschedule(ws: WorkspaceInfo) {
  const qc = useQueryClient();
  const listKey = [...calKeys.all(ws.id), "events"] as const;
  return useMutation({
    mutationFn: async ({ ev, start, end }: { ev: CalendarEvent; start: Date; end: Date }) =>
      (await calendarApi.update(ws.id, ev.id, { starts_at: start.toISOString(), ends_at: end.toISOString() }, ev.etag)).data,
    onMutate: async ({ ev, start, end }) => {
      await qc.cancelQueries({ queryKey: listKey });
      const snapshot = qc.getQueriesData<CalendarEvent[]>({ queryKey: listKey });
      qc.setQueriesData<CalendarEvent[]>({ queryKey: listKey }, (old) =>
        old?.map((x) => x.id === ev.id ? { ...x, starts_at: start.toISOString(), ends_at: end.toISOString() } : x));
      return { snapshot };
    },
    onError: (e, _v, ctx) => {
      ctx?.snapshot.forEach(([key, data]: [QueryKey, CalendarEvent[] | undefined]) => qc.setQueryData(key, data));
      toast.error(e instanceof ApiError && e.status === 412
        ? "Someone else changed this event — showing the latest version."
        : e instanceof ApiError ? e.message : "Couldn't move the event");
    },
    onSuccess: (fresh) => {
      qc.setQueriesData<CalendarEvent[]>({ queryKey: listKey }, (old) =>
        old?.map((x) => x.id === fresh.id ? { ...x, starts_at: fresh.starts_at, ends_at: fresh.ends_at, etag: fresh.etag, updated_at: fresh.updated_at } : x));
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: calKeys.all(ws.id) });
    },
  });
}
