"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/sdk/api";
import type { WorkspaceInfo } from "@/sdk/types";
import type { NavEntry } from "@/lib/modules";

/** Per-user sidebar preferences for one workspace (GET/PUT /workspaces/{id}/nav). */
export interface NavPin { type: string; id: string; title: string; href: string }
export interface NavPrefs { order_keys: string[]; hidden_keys: string[]; pinned: NavPin[]; collapsed: boolean }

export const EMPTY_PREFS: NavPrefs = { order_keys: [], hidden_keys: [], pinned: [], collapsed: false };
/** Pins of whole sidebar entries use this type; other types are entity pins. */
export const MODULE_PIN = "module";

export function applyPrefs(items: NavEntry[], prefs?: NavPrefs) {
  if (!prefs?.order_keys.length) return items;
  const rank = new Map(prefs.order_keys.map((k, i) => [k, i]));
  return [...items].sort((a, b) => (rank.get(a.key) ?? 1000 + a.order) - (rank.get(b.key) ?? 1000 + b.order));
}

export function useNavPrefs(workspace: WorkspaceInfo | null) {
  const qc = useQueryClient();
  const navKey = ["workspace", workspace?.id, "nav"];
  const query = useQuery({
    queryKey: navKey,
    queryFn: () => api.get<NavPrefs>(`/workspaces/${workspace!.id}/nav`),
    enabled: !!workspace,
  });
  const save = useMutation({
    mutationFn: (p: NavPrefs) => api.put<NavPrefs>(`/workspaces/${workspace!.id}/nav`, p),
    onMutate: async (p) => {
      await qc.cancelQueries({ queryKey: navKey });
      const prev = qc.getQueryData<NavPrefs>(navKey);
      qc.setQueryData(navKey, p);
      return { prev };
    },
    onError: (_e, _p, ctx) => { if (ctx?.prev) qc.setQueryData(navKey, ctx.prev); },
  });
  return { prefs: query.data, current: query.data ?? EMPTY_PREFS, isLoading: query.isLoading, error: query.error, refetch: query.refetch, save };
}
