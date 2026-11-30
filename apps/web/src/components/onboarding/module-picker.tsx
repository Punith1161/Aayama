"use client";
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@aayama/ui";
import { Icon } from "@/sdk/components";
import { groupByCategory, type CatalogueModule } from "@/lib/module-selection";

function AnimatedCheck({ checked }: { checked: boolean }) {
  const reduce = useReducedMotion();
  return (
    <span aria-hidden="true"
      className={cn("grid size-5 shrink-0 place-items-center rounded-[5px] border transition-colors motion-reduce:transition-none",
        checked ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]" : "border-[var(--border-strong)] bg-[var(--surface)]")}>
      <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
        <motion.path d="M20 6 9 17l-5-5"
          initial={false}
          animate={reduce ? { opacity: checked ? 1 : 0, pathLength: 1 } : { pathLength: checked ? 1 : 0, opacity: checked ? 1 : 0 }}
          transition={{ duration: reduce ? 0.1 : 0.25, ease: "easeOut" }} />
      </svg>
    </span>
  );
}

/** Module checklist grouped by category; cards lift on hover and check with a path animation (§18). */
export function ModulePicker({ modules, selected, recommended, onToggle, disabled }: {
  modules: CatalogueModule[]; selected: string[]; recommended: string[]; onToggle: (key: string, on: boolean) => void; disabled?: boolean;
}) {
  const reduce = useReducedMotion();
  const groups = groupByCategory(modules);
  return (
    <div className="grid gap-6">
      {groups.map((g) => (
        <fieldset key={g.category} className="grid gap-2" disabled={disabled}>
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{g.label}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {g.modules.map((m) => {
              const on = selected.includes(m.key);
              const deps = m.requires.map((r) => modules.find((x) => x.key === r)?.name).filter(Boolean);
              return (
                <motion.label key={m.key} whileHover={reduce || disabled ? undefined : { y: -2 }}
                  transition={{ type: "spring", stiffness: 400, damping: 25 }}
                  className={cn("flex cursor-pointer items-start gap-3 rounded-[var(--radius-lg)] border bg-[var(--surface)] p-3 shadow-[var(--shadow-sm)] hover:shadow-[var(--shadow-lg)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]",
                    on ? "border-[var(--accent)]" : "border-[var(--border)]", disabled && "cursor-not-allowed opacity-60")}>
                  <input type="checkbox" className="sr-only" checked={on} onChange={(e) => onToggle(m.key, e.target.checked)}
                    aria-describedby={`mod-${m.key}-desc`} data-module={m.key} />
                  <AnimatedCheck checked={on} />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      <Icon name={m.icon} className="text-[var(--muted)]" /> {m.name}
                      {recommended.includes(m.key) && <span className="rounded-full bg-[var(--accent-soft)] px-1.5 text-[10px] font-medium text-[var(--accent-strong)]">Recommended</span>}
                    </span>
                    <span id={`mod-${m.key}-desc`} className="text-xs text-[var(--muted)]">
                      {m.description}{deps.length ? ` Needs ${deps.join(", ")}.` : ""}
                    </span>
                    {m.widgets && m.widgets.length > 0 && (
                      <span className="text-[11px] text-[var(--muted)]">Widgets: {m.widgets.map((w) => w.title).join(", ")}</span>
                    )}
                  </span>
                </motion.label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
