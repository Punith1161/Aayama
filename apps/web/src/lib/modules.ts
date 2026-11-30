"use client";
import { useQuery } from "@tanstack/react-query";
import { MODULE_LOADERS, MODULE_MANIFESTS } from "@/generated/modules";
import type { FrontendModule, ModuleManifest, WorkspaceInfo } from "@/sdk/types";

const cache = new Map<string, Promise<FrontendModule>>();

/** Lazy-load a module's frontend bundle (§13: bundle grows only with enabled modules). */
export function loadModule(key: string): Promise<FrontendModule | null> {
  const loader = MODULE_LOADERS[key];
  if (!loader) return Promise.resolve(null);
  if (!cache.has(key)) cache.set(key, loader());
  return cache.get(key)!;
}

export function useFrontendModule(key: string | undefined) {
  return useQuery({
    queryKey: ["frontend-module", key],
    queryFn: () => loadModule(key!),
    enabled: !!key,
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

/** Load every enabled module's frontend for a workspace (for widgets, tabs, quick capture). */
export function useEnabledFrontendModules(ws: WorkspaceInfo | null | undefined) {
  const keys = (ws?.modules ?? []).filter((k) => MODULE_LOADERS[k]).sort();
  return useQuery({
    queryKey: ["frontend-modules", keys],
    queryFn: async () => (await Promise.all(keys.map(loadModule))).filter(Boolean) as FrontendModule[],
    enabled: !!ws,
    staleTime: Infinity,
  });
}

export function manifestByNavSegment(segment: string): ModuleManifest | undefined {
  return MODULE_MANIFESTS.find((m) => m.nav.some((n) => n.path.split("/")[0] === segment));
}

export interface NavEntry { key: string; label: string; href: string; icon: string; order: number; module: string }

export function navFor(ws: WorkspaceInfo): NavEntry[] {
  const out: NavEntry[] = [];
  for (const m of MODULE_MANIFESTS) {
    if (!ws.modules.includes(m.key)) continue;
    for (const n of m.nav) {
      out.push({ key: n.path.split("/")[0]!, label: n.label, href: `/w/${ws.slug}/${n.path}`, icon: n.icon ?? m.icon, order: n.order ?? 100, module: m.key });
    }
  }
  return out.sort((a, b) => a.order - b.order);
}
