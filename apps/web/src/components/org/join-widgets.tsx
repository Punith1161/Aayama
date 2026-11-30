"use client";
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Building2, Check, Clock, Copy, Users } from "lucide-react";
import { Avatar, Badge, Button, Card, Input, cn } from "@aayama/ui";
import { RoleChip } from "@/sdk/components";
import { ambiguousChars, extractJoinCode } from "@/lib/join-code";
import type { JoinPreview } from "@/lib/org-types";

/** Code field: auto-formats to XXX-XXXX-XXXX and explains the alphabet. */
export function JoinCodeInput({ id, value, onChange, invalid, describedBy, autoFocus, disabled }: {
  id: string; value: string; onChange: (v: string) => void; invalid?: boolean; describedBy?: string; autoFocus?: boolean; disabled?: boolean;
}) {
  const bad = ambiguousChars(value);
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">Join code</label>
      <Input id={id} value={value} autoFocus={autoFocus} disabled={disabled}
        onChange={(e) => onChange(extractJoinCode(e.target.value))}
        onPaste={(e) => { e.preventDefault(); onChange(extractJoinCode(e.clipboardData.getData("text"))); }}
        placeholder="ABC-7K3Q-9XF2" autoComplete="off" autoCapitalize="characters" spellCheck={false} inputMode="text"
        aria-invalid={invalid || bad.length > 0 || undefined}
        aria-describedby={[`${id}-hint`, describedBy].filter(Boolean).join(" ")}
        className="h-11 font-mono text-lg tracking-[0.15em] uppercase" maxLength={13} />
      <p id={`${id}-hint`} className="text-xs text-[var(--muted)]">
        {bad.length
          ? <span className="text-[var(--warning)]">Codes never contain {bad.join(", ")} — check for 0/O and 1/I mix-ups.</span>
          : "Codes look like ABC-7K3Q-9XF2 and never use 0, O, 1 or I. Case doesn't matter."}
      </p>
    </div>
  );
}

/** Preview of what a code grants; pulses once when it resolves. */
export function JoinPreviewCard({ preview, className }: { preview: JoinPreview; className?: string }) {
  const reduce = useReducedMotion();
  const o = preview.organisation;
  return (
    <motion.div
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
      animate={reduce ? { opacity: 1 } : { opacity: 1, scale: [0.96, 1.02, 1], boxShadow: ["0 0 0 0 rgba(80,70,229,0.45)", "0 0 0 10px rgba(80,70,229,0)", "0 0 0 0 rgba(80,70,229,0)"] }}
      transition={{ duration: reduce ? 0.15 : 0.6 }}
      className={cn("rounded-[var(--radius-lg)]", className)}>
      <Card className="grid gap-3 p-4" aria-label={`Preview: ${o.name}`}>
        <div className="flex items-center gap-3">
          {o.logo_url ? <img src={o.logo_url} alt="" className="size-10 shrink-0 rounded-md object-cover" /> : (
            <span className="grid size-10 shrink-0 place-items-center rounded-md bg-[var(--accent-soft)] text-[var(--accent-strong)]"><Building2 className="size-5" aria-hidden /></span>
          )}
          <div className="min-w-0">
            <p className="truncate font-semibold" title={o.name}>{o.name}</p>
            <p className="flex items-center gap-1 text-sm tabular-nums text-[var(--muted)]"><Users className="size-3.5 shrink-0" aria-hidden /> {o.member_count} {o.member_count === 1 ? "member" : "members"}</p>
          </div>
        </div>
        <dl className="grid gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-2"><dt className="text-[var(--muted)]">You'll join as</dt><dd><RoleChip role={preview.role} /></dd></div>
          <div className="grid gap-1">
            <dt className="text-[var(--muted)]">Workspaces you'll get</dt>
            <dd>
              {preview.workspaces.length ? (
                <ul className="flex min-w-0 flex-wrap gap-1.5">{preview.workspaces.map((w) => <li key={w.id} className="min-w-0 max-w-full"><Badge>{w.name}</Badge></li>)}</ul>
              ) : <span>None yet — an admin can add you to workspaces or projects.</span>}
            </dd>
          </div>
          {preview.requires_approval && (
            <div className="flex items-center gap-1.5 text-[var(--warning)]"><dt className="sr-only">Approval</dt><dd className="flex items-center gap-1.5"><Clock className="size-4" aria-hidden /> An admin approves new members for this code.</dd></div>
          )}
        </dl>
        {preview.already_member && <p role="note" className="text-sm text-[var(--muted)]">You're already a member of this organisation.</p>}
      </Card>
    </motion.div>
  );
}

export function CopyButton({ text, label = "Copy", size = "sm" }: { text: string; label?: string; size?: "sm" | "md" }) {
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <Button type="button" variant="secondary" size={size} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setCopied(false); }
    }}>
      {copied ? <Check /> : <Copy />} {copied ? "Copied" : label}
      <span className="sr-only" aria-live="polite">{copied ? "Copied to clipboard" : ""}</span>
    </Button>
  );
}

/** A plain join code shown exactly once (create / rotate). */
export function OneTimeCode({ code, orgName }: { code: string; orgName?: string }) {
  const link = typeof window !== "undefined" ? `${window.location.origin}/join/${code}` : `/join/${code}`;
  return (
    <div className="grid gap-3 rounded-[var(--radius-lg)] border border-[var(--accent)] bg-[var(--accent-soft)] p-4" role="group" aria-label="New join code">
      <p className="text-sm [overflow-wrap:anywhere]">Share this code{orgName ? ` so people can join ${orgName}` : ""}.</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="max-w-full rounded-md bg-[var(--surface)] px-3 py-2 font-mono text-lg font-semibold tracking-[0.15em] [overflow-wrap:anywhere]" data-testid="join-code">{code}</code>
        <CopyButton text={code} label="Copy code" />
        <CopyButton text={link} label="Copy link" />
      </div>
      <p className="text-xs font-medium text-[var(--warning)]">You won't see this code again. Copy it now — you can rotate it later in organisation settings.</p>
    </div>
  );
}

export function OrgAvatar({ name, logo, size = 32 }: { name: string; logo?: string | null; size?: number }) {
  return logo ? <img src={logo} alt="" width={size} height={size} className="shrink-0 rounded-md object-cover" style={{ width: size, height: size }} />
    : <Avatar name={name} size={size} className="rounded-md" />;
}
