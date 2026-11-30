import * as React from "react";
import { cn } from "./cn";

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] shadow-[var(--shadow-xs)]", className)} {...props} />;
}
export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex items-center justify-between gap-2 px-4 pt-3.5 pb-2", className)} {...props} />;
}
export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn("text-sm font-semibold tracking-[-0.005em] text-[var(--fg)]", className)} {...props} />;
}
export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-4 pb-4", className)} {...props} />;
}

const badgeTones = {
  neutral: "bg-[var(--surface-2)] text-[var(--fg-2)] border-[var(--border)]",
  accent: "bg-[var(--accent-soft)] text-[var(--accent-strong)] border-transparent",
  success: "bg-[var(--success-soft)] text-[var(--success)] border-transparent",
  warning: "bg-[var(--warning-soft)] text-[var(--warning)] border-transparent",
  danger: "bg-[var(--danger-soft)] text-[var(--danger)] border-transparent",
  highlight: "bg-[var(--highlight-soft)] text-[var(--highlight-strong)] border-transparent",
} as const;
export type BadgeTone = keyof typeof badgeTones;

export function Badge({ tone = "neutral", className, ...props }: React.HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium leading-4", badgeTones[tone], className)} {...props} />;
}

export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden="true" className={cn("animate-pulse motion-reduce:animate-none rounded-[var(--radius-sm)] bg-[var(--surface-2)]", className)} {...props} />;
}

function initials(name: string) {
  return name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";
}
function hue(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export function Avatar({ name, src, size = 28, className, ring }: { name: string; src?: string | null; size?: number; className?: string; ring?: boolean }) {
  const style = { width: size, height: size, fontSize: Math.max(10, size * 0.38) };
  const base = cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold select-none", ring && "ring-2 ring-[var(--surface)]", className);
  if (src) return <img src={src} alt={name} title={name} className={base} style={style} referrerPolicy="no-referrer" />;
  return (
    <span role="img" aria-label={name} title={name} className={base}
      style={{ ...style, background: `hsl(${hue(name)} 65% 88%)`, color: `hsl(${hue(name)} 45% 28%)` }}>
      {initials(name)}
    </span>
  );
}

export function EmptyState({ icon, title, description, action, className }: { icon?: React.ReactNode; title: string; description?: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--surface)]/60 px-6 py-12 text-center", className)}>
      {/* Plain icons sit on a soft tile; an illustration marked data-mascot keeps its own size. */}
      {icon && <div className="text-[var(--muted)] [&>svg:not([data-mascot])]:box-content [&>svg:not([data-mascot])]:size-6 [&>svg:not([data-mascot])]:rounded-[var(--radius-md)] [&>svg:not([data-mascot])]:bg-[var(--surface-2)] [&>svg:not([data-mascot])]:p-2.5 [&_svg:not([data-mascot])]:size-6">{icon}</div>}
      <div className="grid gap-1">
        <p className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--fg)]">{title}</p>
        {description && <p className="max-w-sm text-sm text-[var(--muted)]">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function ProgressBar({ value, label, className }: { value: number; label?: string; className?: string }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={label}
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]", className)}>
      <div className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${v}%` }} />
    </div>
  );
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="inline-flex min-w-5 items-center justify-center rounded-[4px] border border-[var(--border)] border-b-[var(--border-strong)] bg-[var(--surface)] px-1.5 py-0.5 font-sans text-[10.5px] font-medium leading-none text-[var(--muted)]">{children}</kbd>;
}
