"use client";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Me, ModuleManifest, WorkspaceInfo } from "./types";
import { MODULE_MANIFESTS } from "@/generated/modules";

/** Stable query keys (§13): ['workspace', wsId, <resource>, filters]. */
export const qk = {
  me: ["me"] as const,
  workspace: (wsId: string) => ["workspace", wsId] as const,
  ws: (wsId: string, ...rest: unknown[]) => ["workspace", wsId, ...rest] as const,
};

export function useMe() {
  return useQuery({ queryKey: qk.me, queryFn: () => api.get<Me>("/me"), staleTime: 30_000 });
}

/** Workspace context always comes from the URL (§13), never from global state. */
export function useWorkspace(): WorkspaceInfo | null {
  const params = useParams<{ wsSlug?: string }>();
  const { data } = useMe();
  if (!params?.wsSlug || !data) return null;
  return data.workspaces.find((w) => w.slug === params.wsSlug) ?? null;
}

export function useRequiredWorkspace(): WorkspaceInfo {
  const ws = useWorkspace();
  if (!ws) throw new Error("useRequiredWorkspace must be used under /w/[wsSlug]");
  return ws;
}

export function manifestOf(key: string): ModuleManifest | undefined {
  return MODULE_MANIFESTS.find((m) => m.key === key);
}

export function useModuleEnabled(key: string, ws?: WorkspaceInfo | null): boolean {
  const current = useWorkspace();
  const w = ws ?? current;
  return !!w?.modules.includes(key);
}

interface PermissionsPayload {
  workspace_role: string | null;
  project_role: string | null;
  org_role: string | null;
  archived: boolean;
  capabilities: string[];
}

export function usePermissions(workspaceId: string | undefined, projectId?: string | null) {
  return useQuery({
    queryKey: ["workspace", workspaceId, "permissions", projectId ?? null],
    queryFn: () => api.get<PermissionsPayload>(`/workspaces/${workspaceId}/permissions`, { query: { project_id: projectId ?? undefined } }),
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

/**
 * UI hint only — the backend is always the source of truth (§6).
 * `usePermission("task.create", { projectId })` → boolean (false while loading).
 */
export function usePermission(capability: string, opts: { projectId?: string | null; workspaceId?: string } = {}): boolean {
  const ws = useWorkspace();
  const { data } = usePermissions(opts.workspaceId ?? ws?.id, opts.projectId);
  return !!data?.capabilities.includes(capability);
}

export function useInvalidate() {
  const qc = useQueryClient();
  return (key: readonly unknown[]) => qc.invalidateQueries({ queryKey: key });
}

export function useWsHref() {
  const ws = useWorkspace();
  return (path = "") => `/w/${ws?.slug ?? ""}${path ? `/${path.replace(/^\//, "")}` : ""}`;
}

export function useNavigate() {
  const router = useRouter();
  return (href: string) => router.push(href);
}
