/** Pure helpers for the per-user dashboard layout (shape owned by the API, schema v2). */
import type { WidgetSpec } from "@/sdk/types";

export interface GridItem { i: string; x: number; y: number; w: number; h: number }
/** `items`: desktop (12 cols) · `md`: tablet (8 cols, derived when null) · `sm_order`: phone stack · `hidden`: removed widgets. */
export interface DashLayout { items: GridItem[]; md: GridItem[] | null; sm_order: string[]; hidden: string[] }

export const DESKTOP_COLS = 12;
export const TABLET_COLS = 8;

/** Derive the 8-column tablet layout when the user never arranged one. */
export function deriveMd(items: GridItem[]): GridItem[] {
  return items.map((it) => {
    const w = Math.max(2, Math.min(TABLET_COLS, Math.round((it.w * TABLET_COLS) / DESKTOP_COLS)));
    return { ...it, w, x: Math.min(TABLET_COLS - w, Math.round((it.x * TABLET_COLS) / DESKTOP_COLS)) };
  });
}

/** Ids shown on the dashboard: placed, not removed, and known to an enabled module. */
export function visibleIds(layout: DashLayout, known: (id: string) => boolean): string[] {
  const hidden = new Set(layout.hidden);
  return layout.items.filter((i) => known(i.i) && !hidden.has(i.i)).map((i) => i.i);
}

/** Phone order: the saved order first, then any visible widget it doesn't mention (reading order). */
export function phoneOrder(layout: DashLayout, visible: string[]): string[] {
  const set = new Set(visible);
  const saved = layout.sm_order.filter((id) => set.has(id));
  const rest = layout.items.filter((i) => set.has(i.i) && !saved.includes(i.i))
    .sort((a, b) => a.y - b.y || a.x - b.x).map((i) => i.i);
  return [...new Set([...saved, ...rest])];
}

const bottom = (items: GridItem[]) => items.reduce((m, i) => Math.max(m, i.y + i.h), 0);

/** Put a widget back (or for the first time) at the bottom of every arrangement. */
export function addWidget(layout: DashLayout, spec: Pick<WidgetSpec, "id" | "default_size">): DashLayout {
  const prev = layout.items.find((i) => i.i === spec.id);
  const others = layout.items.filter((i) => i.i !== spec.id);
  const [w, h] = prev ? [prev.w, prev.h] : spec.default_size;
  const item = { i: spec.id, x: 0, y: bottom(others), w: Math.min(w, DESKTOP_COLS), h };
  const mdOthers = layout.md?.filter((i) => i.i !== spec.id) ?? null;
  return {
    items: [...others, item],
    md: mdOthers && [...mdOthers, { ...item, y: bottom(mdOthers), w: Math.min(item.w, TABLET_COLS) }],
    sm_order: [...layout.sm_order.filter((id) => id !== spec.id), spec.id],
    hidden: layout.hidden.filter((id) => id !== spec.id),
  };
}

/** Take a widget off the dashboard. Its position is kept so the server never "re-discovers" it as new. */
export function removeWidget(layout: DashLayout, id: string): DashLayout {
  return { ...layout, hidden: layout.hidden.includes(id) ? layout.hidden : [...layout.hidden, id] };
}

/** Swap a widget with its neighbour in the phone stack. Returns the layout unchanged at either end. */
export function moveInStack(layout: DashLayout, order: string[], id: string, dir: -1 | 1): DashLayout {
  const i = order.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return layout;
  const next = [...order];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return { ...layout, sm_order: next };
}

/** Write a grid arrangement back, keeping positions of widgets not in the grid (removed or from disabled modules). */
export function applyGrid(layout: DashLayout, bp: "lg" | "md", grid: GridItem[]): DashLayout {
  const clean = grid.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
  const ids = new Set(clean.map((c) => c.i));
  if (bp === "lg") return { ...layout, items: [...clean, ...layout.items.filter((i) => !ids.has(i.i))] };
  const base = layout.md ?? deriveMd(layout.items);
  return { ...layout, md: [...clean, ...base.filter((i) => !ids.has(i.i))] };
}

export function sameLayout(a: DashLayout, b: DashLayout) {
  return JSON.stringify(a) === JSON.stringify(b);
}
