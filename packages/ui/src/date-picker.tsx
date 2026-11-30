"use client";
import * as React from "react";
import { cn } from "./cn";
import { Popover, PopoverContent, PopoverTrigger } from "./overlays";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function parse(v?: string): Date | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number) as [number, number, number];
  const dt = new Date(y, m - 1, d);
  return Number.isNaN(dt.getTime()) ? null : dt;
}
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const label = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={dir === "left" ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
    </svg>
  );
}

export interface DateInputProps {
  id?: string;
  value?: string;
  onChange?: (e: { target: { value: string } }) => void;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

/** Drop-in replacement for `<Input type="date">`: same ISO `value`, same `onChange` shape, modern popover calendar. */
export function DateInput({ id, value = "", onChange, min, max, required, disabled, className, placeholder = "Pick a date", ...aria }: DateInputProps) {
  const selected = parse(value);
  const minD = parse(min);
  const maxD = parse(max);
  const [open, setOpen] = React.useState(false);
  const [view, setView] = React.useState(() => selected ?? new Date());
  const [focus, setFocus] = React.useState<Date>(() => selected ?? new Date());
  const gridRef = React.useRef<HTMLDivElement>(null);
  const todayD = new Date();
  const todayIso = iso(todayD);

  React.useEffect(() => {
    if (open) { const base = selected ?? new Date(); setView(base); setFocus(base); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const blocked = (d: Date) => (minD && d < minD) || (maxD && d > maxD) || false;
  const pick = (d: Date | null) => { onChange?.({ target: { value: d ? iso(d) : "" } }); setOpen(false); };

  const first = new Date(view.getFullYear(), view.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i - lead));

  const move = (d: Date) => {
    setFocus(d);
    if (d.getMonth() !== view.getMonth() || d.getFullYear() !== view.getFullYear()) setView(d);
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLButtonElement>(`[data-iso="${iso(d)}"]`)?.focus());
  };
  const onKey = (e: React.KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) { e.preventDefault(); move(addDays(focus, step[e.key]!)); }
    else if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      const n = e.key === "PageUp" ? -1 : 1;
      move(new Date(focus.getFullYear(), focus.getMonth() + n, Math.min(focus.getDate(), 28)));
    }
  };
  const nav = (n: number) => setView(new Date(view.getFullYear(), view.getMonth() + n, 1));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className={cn("relative min-w-0", className)}>
        <PopoverTrigger asChild>
          <button
            type="button"
            id={id}
            disabled={disabled}
            {...aria}
            className={cn(
              "flex h-9 w-full min-w-0 items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)]/70 bg-[var(--surface)] px-3 text-left text-sm shadow-[var(--shadow-xs)] transition-[border-color,box-shadow] duration-150 hover:border-[var(--border-strong)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--ring-soft)] disabled:cursor-not-allowed disabled:bg-[var(--surface-2)] disabled:opacity-60 aria-[invalid=true]:border-[var(--danger)] motion-reduce:transition-none",
              open && "border-[var(--accent)] ring-[3px] ring-[var(--ring-soft)]",
            )}
          >
            <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-[var(--muted)]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="4" width="18" height="18" rx="3" /><path d="M16 2v4M8 2v4M3 10h18" />
            </svg>
            <span className={cn("truncate", !selected && "text-[var(--muted)]")}>{selected ? label(selected) : placeholder}</span>
          </button>
        </PopoverTrigger>
        {required && <input tabIndex={-1} aria-hidden required value={value} onChange={() => {}} className="pointer-events-none absolute inset-0 opacity-0" />}
      </div>
      <PopoverContent className="w-[17.5rem] p-3" onKeyDown={onKey}>
        <div className="mb-2 flex items-center justify-between">
          <button type="button" onClick={() => nav(-1)} aria-label="Previous month" className="grid size-8 place-items-center rounded-full text-[var(--fg-2)] transition-colors hover:bg-[var(--surface-2)]"><Chevron dir="left" /></button>
          <div className="text-sm font-semibold tracking-tight" aria-live="polite">{MONTHS[view.getMonth()]} {view.getFullYear()}</div>
          <button type="button" onClick={() => nav(1)} aria-label="Next month" className="grid size-8 place-items-center rounded-full text-[var(--fg-2)] transition-colors hover:bg-[var(--surface-2)]"><Chevron dir="right" /></button>
        </div>
        <div className="mb-1 grid grid-cols-7 text-center text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
          {WEEKDAYS.map((w) => <div key={w} className="py-1">{w.slice(0, 2)}</div>)}
        </div>
        <div ref={gridRef} role="grid" className="grid grid-cols-7 gap-y-0.5">
          {cells.map((d) => {
            const k = iso(d);
            const out = d.getMonth() !== view.getMonth();
            const sel = selected && k === iso(selected);
            const isToday = k === todayIso;
            const dis = blocked(d);
            return (
              <button
                key={k}
                type="button"
                role="gridcell"
                data-iso={k}
                disabled={dis}
                aria-selected={sel || undefined}
                aria-current={isToday ? "date" : undefined}
                tabIndex={k === iso(focus) ? 0 : -1}
                onClick={() => pick(d)}
                className={cn(
                  "mx-auto grid size-9 place-items-center rounded-full text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
                  out ? "text-[var(--muted)]/60" : "text-[var(--fg)]",
                  !sel && !dis && "hover:bg-[var(--surface-2)]",
                  isToday && !sel && "font-semibold text-[var(--accent)] ring-1 ring-inset ring-[var(--accent)]/50",
                  sel && "bg-[var(--accent)] font-semibold text-white shadow-[var(--shadow-xs)]",
                  dis && "cursor-not-allowed opacity-30",
                )}
              >
                {d.getDate()}
              </button>
            );
          })}
        </div>
        <div className="mt-2 flex items-center justify-between border-t border-[var(--border)] pt-2 text-xs font-medium">
          <button type="button" disabled={blocked(todayD)} onClick={() => pick(todayD)} className="rounded-md px-2 py-1 text-[var(--accent)] hover:bg-[var(--surface-2)] disabled:opacity-40">Today</button>
          {!required && selected && <button type="button" onClick={() => pick(null)} className="rounded-md px-2 py-1 text-[var(--muted)] hover:bg-[var(--surface-2)]">Clear</button>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
