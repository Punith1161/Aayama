"use client";
import * as React from "react";
import { create } from "zustand";
import { Button } from "@aayama/ui";
import { Kiri } from "@/sdk/components";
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

/** Kiri's three-stop tour (§2 step 8). Optional; replayable from the account menu. */
export function Tour() {
  const { step, set } = useTour();
  const kiri = useUi((s) => s.kiriEnabled);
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
      <div className="absolute inset-0 animate-fade-in bg-[var(--overlay)]" onClick={() => set(null)} />
      {rect && <div className="pointer-events-none absolute rounded-[var(--radius-lg)] ring-2 ring-[var(--accent)] ring-offset-4 ring-offset-[color-mix(in_srgb,var(--accent)_18%,transparent)] transition-all duration-200 ease-out motion-reduce:transition-none"
        style={{ top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8 }} />}
      <div key={step} className="absolute w-80 max-w-[calc(100vw-2rem)] animate-slide-up rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow-lg)]" style={{ top, left }}>
        <div className="flex gap-3">
          {kiri && <Kiri size={52} mood={step + 1 === STOPS.length ? "high-five" : "happy"} />}
          <div>
            <h2 id="tour-title" ref={headingRef} tabIndex={-1} className="text-[15px] font-semibold tracking-[-0.01em] outline-none">{stop.title}</h2>
            <p className="mt-1 text-sm text-[var(--muted)]" aria-live="polite">{stop.body}</p>
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
            <span className="flex gap-1" aria-hidden>
              {STOPS.map((_, i) => <span key={i} className={i === step ? "h-1.5 w-4 rounded-full bg-[var(--accent)]" : "size-1.5 rounded-full bg-[var(--border-strong)]"} />)}
            </span>
            <span className="tabular-nums">Stop {step + 1} of {STOPS.length}</span>
          </span>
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
