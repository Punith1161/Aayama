"use client";
import * as React from "react";
import { create } from "zustand";
import { Button } from "@aayama/ui";
import { Pico } from "@/sdk/components";
import { useUi } from "@/sdk/ui-store";

const STOPS = [
  { target: "switcher", title: "Your workspaces", body: "Switch between home, office and freelance workspaces here. Each has its own modules and dashboard." },
  { target: "capture", title: "Quick capture", body: "Jot down a task, an expense or a note in one line. Aayama works out where it belongs and asks you to confirm." },
  { target: "palette", title: "Command palette", body: "Press ⌘K / Ctrl+K anywhere to search everything, jump to a page, or capture." },
] as const;

export const useTour = create<{ step: number | null; start: () => void; set: (s: number | null) => void }>((set) => ({
  step: null,
  start: () => set({ step: 0 }),
  set: (step) => set({ step }),
}));

/** Pico's three-stop tour (§2 step 8). Optional; replayable from the Help menu. */
export function Tour() {
  const { step, set } = useTour();
  const pico = useUi((s) => s.picoEnabled);
  const [rect, setRect] = React.useState<DOMRect | null>(null);
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => {
    try {
      if (localStorage.getItem("aayama.tour") === "pending") { localStorage.removeItem("aayama.tour"); set(0); }
    } catch { /* storage unavailable */ }
  }, [set]);

  React.useEffect(() => {
    if (step === null) return;
    const el = document.querySelector(`[data-tour="${STOPS[step]!.target}"]`);
    setRect(el?.getBoundingClientRect() ?? null);
    headingRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") set(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, set]);

  if (step === null) return null;
  const stop = STOPS[step]!;
  const top = rect ? Math.min(rect.bottom + 12, window.innerHeight - 220) : window.innerHeight / 3;
  const left = rect ? Math.min(Math.max(rect.left, 16), window.innerWidth - 336) : window.innerWidth / 2 - 160;
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="absolute inset-0 bg-black/40" onClick={() => set(null)} />
      {rect && <div className="pointer-events-none absolute rounded-lg ring-4 ring-[var(--accent)] transition-all duration-300 motion-reduce:transition-none"
        style={{ top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8 }} />}
      <div className="absolute w-80 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow-lg)]" style={{ top, left }}>
        <div className="flex gap-3">
          {pico && <Pico size={48} />}
          <div>
            <h2 id="tour-title" ref={headingRef} tabIndex={-1} className="font-semibold outline-none">{stop.title}</h2>
            <p className="mt-1 text-sm text-[var(--muted)]" aria-live="polite">{stop.body}</p>
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <span className="text-xs text-[var(--muted)]">Stop {step + 1} of {STOPS.length}</span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => set(null)}>Skip</Button>
            {step > 0 && <Button variant="secondary" size="sm" onClick={() => set(step - 1)}>Back</Button>}
            <Button size="sm" onClick={() => set(step + 1 < STOPS.length ? step + 1 : null)}>{step + 1 < STOPS.length ? "Next" : "Done"}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
