import * as React from "react";
import { cn } from "./cn";

const field =
  "flex w-full min-w-0 rounded-[var(--radius-md)] border border-[var(--border-strong)]/70 bg-[var(--surface)] px-3 text-sm text-[var(--fg)] shadow-[var(--shadow-xs)] transition-[border-color,box-shadow] duration-150 ease-out placeholder:text-[var(--muted)] hover:border-[var(--border-strong)] focus-visible:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--ring-soft)] disabled:cursor-not-allowed disabled:bg-[var(--surface-2)] disabled:opacity-60 aria-[invalid=true]:border-[var(--danger)] aria-[invalid=true]:focus-visible:ring-[color-mix(in_srgb,var(--danger)_22%,transparent)] motion-reduce:transition-none";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn(field, "h-9 file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-medium", className)} {...props} />,
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => <textarea ref={ref} className={cn(field, "min-h-20 py-2", className)} {...props} />,
);
Textarea.displayName = "Textarea";

export const NativeSelect = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => <select ref={ref} className={cn(field, "h-9 cursor-pointer truncate pr-8", className)} {...props} />,
);
NativeSelect.displayName = "NativeSelect";

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-sm font-medium text-[var(--fg)]", className)} {...props} />;
}

export function Field({
  label, hint, error, children, id,
}: { label: string; hint?: string; error?: string; children: React.ReactElement<{ id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean }>; id: string }) {
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {React.cloneElement(children, { id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {hint && !error && <p id={`${id}-hint`} className="text-xs text-[var(--muted)] [overflow-wrap:anywhere]">{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="text-xs font-medium text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p>}
    </div>
  );
}
