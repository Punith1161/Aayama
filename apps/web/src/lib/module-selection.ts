/** Pure module-picker logic for onboarding (§2 step 4): availability, recommendations, dependency auto-tick. */
import type { ModuleManifest } from "@/sdk/types";

export type Template = "personal" | "office" | "freelance" | "other";
export type WorkspaceType = "personal" | "organisation";

/** The subset of a manifest the picker needs (both `/modules` and MODULE_MANIFESTS satisfy it). */
export type CatalogueModule = Pick<ModuleManifest,
  "key" | "name" | "category" | "description" | "icon" | "requires" | "recommended_for" | "workspace_types" | "system"
> & { widgets?: { id: string; title: string }[] };

export const CATEGORY_ORDER = ["work", "money", "life", "collaboration"] as const;
export const CATEGORY_LABEL: Record<string, string> = { work: "Work", money: "Money", life: "Life", collaboration: "Collaboration" };

/** Modules a user can pick for this workspace type (system modules are always on and hidden). */
export function availableModules<M extends CatalogueModule>(catalogue: M[], wsType: WorkspaceType): M[] {
  return catalogue.filter((m) => !m.system && m.workspace_types.includes(wsType));
}

export function groupByCategory<M extends CatalogueModule>(mods: M[]): { category: string; label: string; modules: M[] }[] {
  const out: { category: string; label: string; modules: M[] }[] = [];
  for (const c of CATEGORY_ORDER) {
    const modules = mods.filter((m) => m.category === c).sort((a, b) => a.name.localeCompare(b.name));
    if (modules.length) out.push({ category: c, label: CATEGORY_LABEL[c]!, modules });
  }
  return out;
}

function byKey<M extends CatalogueModule>(catalogue: M[]) {
  return new Map(catalogue.map((m) => [m.key, m]));
}

/** Every module `key` needs, transitively (excluding itself and unknown/system modules). */
export function dependenciesOf(key: string, catalogue: CatalogueModule[]): string[] {
  const map = byKey(catalogue);
  const seen = new Set<string>();
  const walk = (k: string) => {
    for (const dep of map.get(k)?.requires ?? []) {
      const d = map.get(dep);
      if (!d || d.system || seen.has(dep) || dep === key) continue;
      seen.add(dep);
      walk(dep);
    }
  };
  walk(key);
  return [...seen];
}

/** Every selected module that (transitively) requires `key`. */
export function dependentsOf(key: string, selected: Iterable<string>, catalogue: CatalogueModule[]): string[] {
  const map = byKey(catalogue);
  const sel = [...selected];
  const out = new Set<string>();
  let frontier = [key];
  while (frontier.length) {
    const next: string[] = [];
    for (const k of sel) {
      if (out.has(k) || k === key) continue;
      if ((map.get(k)?.requires ?? []).some((r) => frontier.includes(r))) { out.add(k); next.push(k); }
    }
    frontier = next;
  }
  return [...out];
}

const nameOf = (key: string, catalogue: CatalogueModule[]) => catalogue.find((m) => m.key === key)?.name ?? key;

function list(names: string[]) {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export interface ToggleResult { selected: string[]; note: string | null }

/**
 * Tick or untick a module. Ticking adds its dependencies ("Invoices needs Clients — added");
 * unticking removes modules that depend on it ("Invoices needs Clients — removed too").
 */
export function toggleModule(selected: string[], key: string, on: boolean, catalogue: CatalogueModule[]): ToggleResult {
  const set = new Set(selected);
  if (on) {
    const added = dependenciesOf(key, catalogue).filter((d) => !set.has(d));
    set.add(key);
    added.forEach((d) => set.add(d));
    const note = added.length ? `${nameOf(key, catalogue)} needs ${list(added.map((d) => nameOf(d, catalogue)))} — added` : null;
    return { selected: order(set, selected), note };
  }
  const removed = dependentsOf(key, set, catalogue);
  set.delete(key);
  removed.forEach((d) => set.delete(d));
  const note = removed.length
    ? `${list(removed.map((d) => nameOf(d, catalogue)))} ${removed.length === 1 ? "needs" : "need"} ${nameOf(key, catalogue)} — removed too`
    : null;
  return { selected: order(set, selected), note };
}

/** Keep the user's original order stable and append newly added keys. */
function order(set: Set<string>, prev: string[]): string[] {
  return [...prev.filter((k) => set.has(k)), ...[...set].filter((k) => !prev.includes(k))];
}

/** Recommended modules for a template, plus their dependencies. */
export function recommendedModules(catalogue: CatalogueModule[], template: Template, wsType: WorkspaceType): string[] {
  const avail = availableModules(catalogue, wsType);
  const availKeys = new Set(avail.map((m) => m.key));
  const set = new Set<string>();
  for (const m of avail) {
    if (!m.recommended_for.includes(template)) continue;
    set.add(m.key);
    dependenciesOf(m.key, catalogue).filter((d) => availKeys.has(d)).forEach((d) => set.add(d));
  }
  return [...set];
}

/** Drop modules not allowed in the final workspace type (e.g. office skipped the organisation step). */
export function restrictToType(selected: string[], catalogue: CatalogueModule[], wsType: WorkspaceType): string[] {
  const ok = new Set(availableModules(catalogue, wsType).map((m) => m.key));
  return selected.filter((k) => ok.has(k));
}

export const TEMPLATE_DEFAULT_NAME: Record<Template, string> = {
  personal: "Home Admin", office: "Office", freelance: "Freelance", other: "My Workspace",
};

/** Office/Team workspaces are organisation workspaces; everything else starts personal. */
export function intendedType(template: Template): WorkspaceType {
  return template === "office" ? "organisation" : "personal";
}
