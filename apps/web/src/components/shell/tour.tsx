"use client";
import * as React from "react";
import { create } from "zustand";
import { motion, useReducedMotion } from "framer-motion";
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

/** Kiri's three-stop tour. Optional; replayable from the account menu. */
export function Tour() {
  const { step, set } = useTour();
  const kiri = useUi((s) => s.kiriEnabled);
  const [rect, setRect] = React.useState<DOMRect | null>(null);
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const reduce = useReducedMotion();
  const [moving, setMoving] = React.useState(false);

  // Kiri flies the card to each stop (flying pose while it travels), then perches.
  React.useEffect(() => {
    if (step === null || reduce) return;
    setMoving(true);
    const id = window.setTimeout(() => setMoving(false), 720);
    return () => window.clearTimeout(id);
  }, [step, reduce]);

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
  const glide = { type: "spring", stiffness: 150, damping: 21, mass: 0.9 } as const;
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="absolute inset-0 animate-fade-in bg-[var(--overlay)]" onClick={() => set(null)} />
      {rect && <motion.div className="pointer-events-none absolute left-0 top-0 rounded-[var(--radius-lg)] ring-2 ring-[var(--accent)] ring-offset-4 ring-offset-[color-mix(in_srgb,var(--accent)_18%,transparent)]"
        initial={false} animate={{ x: rect.left - 4, y: rect.top - 4, width: rect.width + 8, height: rect.height + 8 }} transition={glide} />}
      {/* One card that glides between stops while Kiri flies it there. */}
      <motion.div className="absolute left-0 top-0 w-80 max-w-[calc(100vw-2rem)] rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow-lg)]"
        initial={{ x: left - 48, y: top + 20, opacity: 0 }} animate={{ x: left, y: top, opacity: 1 }} transition={glide}>
        <div className="flex gap-3">
          {kiri && (
            <motion.span className="-mt-1 inline-flex shrink-0" animate={moving ? { y: -8, rotate: -4 } : { y: 0, rotate: 0 }} transition={{ type: "spring", stiffness: 260, damping: 18 }}>
              <Kiri size={52} mood={moving ? "flying" : step + 1 === STOPS.length ? "high-five" : "happy"} />
            </motion.span>
          )}
          <div key={step} className="animate-fade-in">
            <h2 id="tour-title" ref={headingRef} tabIndex={-1} className="text-[15px] font-semibold tracking-[-0.01em] outline-none">{stop.title}</h2>
            <p className="mt-1 text-sm text-[var(--muted)]" aria-live="polite">{stop.body}</p>
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
            <span className="flex gap-1" aria-hidden>
              {STOPS.map((_, i) => <span key={i} className={i === step ? "h-1.5 w-4 rounded-full bg-[var(--accent)] transition-all duration-200" : "h-1.5 w-1.5 rounded-full bg-[var(--border-strong)] transition-all duration-200"} />)}
            </span>
            <span className="tabular-nums">Stop {step + 1} of {STOPS.length}</span>
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => set(null)}>Skip</Button>
            {step > 0 && <Button variant="secondary" size="sm" onClick={() => set(step - 1)}>Back</Button>}
            <Button size="sm" onClick={() => set(step + 1 < STOPS.length ? step + 1 : null)}>{step + 1 < STOPS.length ? "Next" : "Done"}</Button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
