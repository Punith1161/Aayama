/** Pure helpers for the per-user dashboard layout (shape owned by the API, schema v2). */
import type { WidgetSpec } from "@/sdk/types";

export interface GridItem { i: string; x: number; y: number; w: number; h: number }
/**
 * `items`: the 12-column grid · `hidden`: removed widgets (their last position is kept).
 * `md` and `sm_order` are legacy tablet/phone fields: we always write `md: null` and the
 * reading order, so phones simply stack widgets top to bottom, left to right.
 */
export interface DashLayout { items: GridItem[]; md: GridItem[] | null; sm_order: string[]; hidden: string[] }

export const COLS = 12;

/** Ids shown on the dashboard: placed, not removed, and known to an enabled module. */
export function visibleIds(layout: DashLayout, known: (id: string) => boolean): string[] {
  const hidden = new Set(layout.hidden);
  return layout.items.filter((i) => known(i.i) && !hidden.has(i.i)).map((i) => i.i);
}

/** Top to bottom, left to right: the order widgets stack in on a phone. */
export function readingOrder(items: GridItem[]): string[] {
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x).map((i) => i.i);
}

/** The shape we save: tablet layout dropped, phone order = reading order of the shown widgets. */
export function forSave(layout: DashLayout): DashLayout {
  const hidden = new Set(layout.hidden);
  return { ...layout, md: null, sm_order: readingOrder(layout.items.filter((i) => !hidden.has(i.i))) };
}

/** Put a widget (back) on the dashboard: at the bottom, full default size. */
export function addWidget(layout: DashLayout, spec: Pick<WidgetSpec, "id" | "default_size">, shown: string[]): DashLayout {
  const visible = new Set(shown);
  const bottom = layout.items.filter((i) => visible.has(i.i) && i.i !== spec.id).reduce((m, i) => Math.max(m, i.y + i.h), 0);
  const [w, h] = spec.default_size;
  return forSave({
    ...layout,
    items: [...layout.items.filter((i) => i.i !== spec.id), { i: spec.id, x: 0, y: bottom, w: Math.min(w, COLS), h }],
    hidden: layout.hidden.filter((id) => id !== spec.id),
  });
}

/** Take a widget off the dashboard. Its position is kept so the server never "re-discovers" it as new. */
export function removeWidget(layout: DashLayout, id: string): DashLayout {
  return forSave({ ...layout, hidden: layout.hidden.includes(id) ? layout.hidden : [...layout.hidden, id] });
}

/** Write the grid's arrangement back, keeping widgets that are not on it (removed or from disabled modules). */
export function applyGrid(layout: DashLayout, grid: readonly GridItem[]): DashLayout {
  const clean = grid.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
  const ids = new Set(clean.map((c) => c.i));
  return forSave({ ...layout, items: [...clean, ...layout.items.filter((i) => !ids.has(i.i))] });
}

/** True when the grid moved or resized any widget compared with the saved items. */
export function gridChanged(items: GridItem[], grid: readonly GridItem[]): boolean {
  const before = new Map(items.map((i) => [i.i, i]));
  return grid.some((c) => {
    const b = before.get(c.i);
    return !b || b.x !== c.x || b.y !== c.y || b.w !== c.w || b.h !== c.h;
  });
}

export function sameLayout(a: DashLayout, b: DashLayout) {
  return JSON.stringify(a) === JSON.stringify(b);
}
