"use client";
import * as React from "react";
import type { GridItem } from "@/components/dashboard/dashboard";

/** A mini 12-column rendering of a dashboard layout (onboarding step 7, settings). */
export function LayoutThumbnail({ items, titles, className }: { items: GridItem[]; titles?: Map<string, string>; className?: string }) {
  const rows = Math.max(8, ...items.map((i) => i.y + i.h));
  const names = items.map((i) => titles?.get(i.i) ?? i.i);
  return (
    <div className={className}>
      <div aria-hidden="true" className="grid gap-1 rounded-md bg-[var(--surface-2)] p-1.5"
        style={{ gridTemplateColumns: "repeat(12, minmax(0, 1fr))", gridTemplateRows: `repeat(${rows}, 6px)` }}>
        {items.length === 0 && (
          <div className="grid place-items-center rounded border border-dashed border-[var(--border-strong)] text-[10px] text-[var(--muted)]"
            style={{ gridColumn: "1 / span 12", gridRow: `1 / span ${rows}` }}>Empty</div>
        )}
        {items.map((it, idx) => (
          <div key={it.i} title={names[idx]}
            className="overflow-hidden rounded-sm border border-[var(--border)] bg-[var(--surface)] px-1 pt-0.5 text-[8px] leading-tight text-[var(--muted)]"
            style={{ gridColumn: `${Math.min(it.x, 11) + 1} / span ${Math.min(it.w, 12 - Math.min(it.x, 11))}`, gridRow: `${it.y + 1} / span ${it.h}` }}>
            <span className="block h-1 w-1/2 rounded-full bg-[var(--accent-soft)]" />
          </div>
        ))}
      </div>
      <p className="sr-only">{items.length ? `${items.length} widgets: ${names.join(", ")}` : "No widgets"}</p>
    </div>
  );
}
