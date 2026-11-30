"use client";
import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotion } from "framer-motion";
import { AlertCircle, Briefcase, Building2, Home, Laptop, Sparkles, Users } from "lucide-react";
import { Button, Card, Field, Input, NativeSelect, Skeleton, Textarea, cn } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { qk } from "@/sdk/hooks";
import { Pico, RoleChip } from "@/sdk/components";
import type { Me, OrgRole } from "@/sdk/types";
import { useUi } from "@/sdk/ui-store";
import { errorMessage } from "@/lib/a11y";
import { previewSlug } from "@/lib/slug";
import type { CatalogueModule, Template } from "@/lib/module-selection";
import type { CreatedOrg } from "@/lib/org-types";
import { canManageOrg } from "@/lib/org-types";
import type { DashLayout } from "@/components/dashboard/dashboard";
import { JoinPanel } from "@/components/org/join-panel";
import { OneTimeCode, CopyButton } from "@/components/org/join-widgets";
import { LayoutThumbnail } from "./layout-thumbnail";
import { ModulePicker } from "./module-picker";
import { parseEmails, type WizardData, type WizardOrg } from "./wizard-state";

// ------------------------------------------------------------------ step 2
const TEMPLATES: { id: Template; title: string; body: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "personal", title: "Personal", body: "Home admin, bills, habits and your own projects.", icon: Home },
  { id: "office", title: "Office / Team", body: "Work with colleagues in an organisation.", icon: Building2 },
  { id: "freelance", title: "Freelance", body: "Clients, projects, time and invoices.", icon: Laptop },
  { id: "other", title: "Something else", body: "Start light and add modules as you go.", icon: Sparkles },
];

export function TemplateStep({ value, onChange }: { value: Template | null; onChange: (t: Template) => void }) {
  const reduce = useReducedMotion();
  return (
    <fieldset>
      <legend className="sr-only">Choose how you will use Aayama</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {TEMPLATES.map((t) => {
          const on = value === t.id;
          return (
            <motion.label key={t.id} whileHover={reduce ? undefined : { y: -2 }}
              className={cn("flex cursor-pointer gap-3 rounded-[var(--radius-lg)] border bg-[var(--surface)] p-4 shadow-[var(--shadow-sm)] hover:shadow-[var(--shadow-lg)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)] sm:min-h-32 sm:flex-col",
                on ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)]")}>
              <input type="radio" name="template" value={t.id} checked={on} onChange={() => onChange(t.id)} className="sr-only" />
              <span className={cn("grid size-10 shrink-0 place-items-center rounded-md", on ? "bg-[var(--accent)] text-[var(--accent-fg)]" : "bg-[var(--surface-2)]")}>
                <t.icon className="size-5" aria-hidden />
              </span>
              <span className="grid gap-0.5">
                <span className="font-semibold">{t.title}</span>
                <span className="text-sm text-[var(--muted)]">{t.body}</span>
              </span>
            </motion.label>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-[var(--muted)]">This only pre-selects modules and a starting layout. Nothing is locked.</p>
    </fieldset>
  );
}

// ------------------------------------------------------------------ step 3
export function NameStep({ name, onChange, locked, error }: { name: string; onChange: (n: string) => void; locked?: { slug: string }; error?: string }) {
  const slug = locked?.slug ?? previewSlug(name);
  return (
    <div className="grid gap-3">
      <Field id="ws-name" label="Workspace name" error={error ?? (name.length > 60 ? "Keep it under 60 characters" : undefined)}
        hint={locked ? "Your workspace is already created — rename it later in workspace settings." : "You can change this later."}>
        <Input value={name} maxLength={60} required autoComplete="off" disabled={!!locked} onChange={(e) => onChange(e.target.value)} className="h-11 text-base" />
      </Field>
      <p className="text-sm text-[var(--muted)]" aria-live="polite">
        Your address: <code className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[var(--fg)]">/w/{name.trim() ? slug : "…"}</code>
        {!locked && <span className="block text-xs">Final URL confirmed on create (a number is added if it's taken).</span>}
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ step 4
export function ModulesStep({ modules, selected, recommended, onToggle, note, loading, locked }: {
  modules: CatalogueModule[]; selected: string[]; recommended: string[]; onToggle: (k: string, on: boolean) => void;
  note: string | null; loading: boolean; locked: boolean;
}) {
  return (
    <div className="grid gap-4">
      {locked && <p role="note" className="rounded-md bg-[var(--surface-2)] px-3 py-2 text-sm">Your workspace is created. Change modules any time in workspace settings → Modules.</p>}
      <div aria-live="polite" className="min-h-5 text-sm text-[var(--accent-strong)]">{note}</div>
      {loading ? <div className="grid gap-2 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div>
        : modules.length === 0 ? <p className="text-sm text-[var(--muted)]">No modules are available yet.</p>
          : <ModulePicker modules={modules} selected={selected} recommended={recommended} onToggle={onToggle} disabled={locked} />}
      {!locked && selected.length === 0 && !loading && <p className="text-sm text-[var(--danger)]" role="alert">Pick at least one module to continue.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ step 5
export function OrgStep({ me, org, onChosen, newCode, onCode, onFinishWithWorkspace }: {
  me: Me; org: WizardOrg | null; onChosen: (o: WizardOrg | null) => void;
  newCode: string | null; onCode: (c: string | null) => void;
  onFinishWithWorkspace: (slug: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = React.useState("");
  const [logo, setLogo] = React.useState("");
  const create = useMutation({
    mutationFn: () => api.post<CreatedOrg>("/organisations", { name: name.trim(), logo_url: logo.trim() || null }),
    onSuccess: async (o) => {
      onCode(o.join_code?.code ?? null);
      onChosen({ mode: "create", id: o.id, name: o.name, slug: o.slug, role: "owner" });
      await qc.invalidateQueries({ queryKey: qk.me });
    },
  });
  const manageable = me.organisations.filter((o) => canManageOrg(o.role));

  if (org) {
    return (
      <div className="grid gap-4">
        <Card className="grid gap-2 p-4" data-org-slug={org.slug}>
          <p className="flex flex-wrap items-center gap-2 font-medium">
            <Building2 className="size-4" aria-hidden /> {org.name} <RoleChip role={org.pending ? "guest" : org.role} />
          </p>
          {org.pending ? (
            <p className="text-sm text-[var(--muted)]">Your request to join is waiting for an admin. Meanwhile we'll create this workspace as a personal one.</p>
          ) : org.mode === "join" && !canManageOrg(org.role) ? (
            <div className="grid gap-2 text-sm">
              <p className="text-[var(--muted)]">You're in! Members can't create organisation workspaces, so the workspace you set up next will be personal.</p>
              {org.granted && org.granted.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {org.granted.map((w) => <Button key={w.id} size="sm" variant="secondary" onClick={() => onFinishWithWorkspace(w.slug)}>Finish and open {w.name}</Button>)}
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm text-[var(--muted)]">Your new workspace will belong to {org.name}.</p>
          )}
        </Card>
        {newCode && <OneTimeCode code={newCode} orgName={org.name} />}
        {org.mode !== "create" && <Button variant="link" className="justify-self-start" onClick={() => onChosen(null)}>Choose a different organisation</Button>}
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      {manageable.length > 0 && (
        <Card className="grid gap-2 p-4">
          <h2 className="text-sm font-semibold">Use an organisation you manage</h2>
          <div className="flex flex-wrap gap-2">
            {manageable.map((o) => (
              <Button key={o.id} variant="secondary" size="sm" onClick={() => onChosen({ mode: "existing", id: o.id, name: o.name, slug: o.slug, role: o.role })}>
                <Building2 /> {o.name}
              </Button>
            ))}
          </div>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="grid content-start gap-3 p-4">
          <h2 className="flex items-center gap-2 font-semibold"><Building2 className="size-4" aria-hidden /> Create an organisation</h2>
          <p className="text-sm text-[var(--muted)]">You become its owner and get a join code to share.</p>
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
            <Field id="org-name" label="Organisation name" error={create.error ? errorMessage(create.error) : undefined}>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="Cfoverse Consulting" />
            </Field>
            <Field id="org-logo" label="Logo URL (optional)">
              <Input type="url" value={logo} onChange={(e) => setLogo(e.target.value)} placeholder="https://…/logo.png" />
            </Field>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Create organisation</Button>
          </form>
        </Card>
        <Card className="grid content-start gap-3 p-4">
          <h2 className="flex items-center gap-2 font-semibold"><Users className="size-4" aria-hidden /> Join with a code</h2>
          <p className="text-sm text-[var(--muted)]">Paste the code your admin shared.</p>
          <JoinPanel idPrefix="onb-join" confirmLabel="Join"
            onJoined={(r, p) => onChosen({
              mode: "join", id: r.organisation.id, name: r.organisation.name, slug: r.organisation.slug,
              role: (r.role ?? p.role) as OrgRole, pending: r.status === "pending", granted: r.status === "joined" ? p.workspaces : [],
            })} />
        </Card>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ step 6
export function InviteStep({ org, isOwner, code, invited, onInvited }: {
  org: WizardOrg; isOwner: boolean; code: string | null; invited: number; onInvited: (n: number) => void;
}) {
  const [text, setText] = React.useState("");
  const [role, setRole] = React.useState<"member" | "admin" | "guest">("member");
  const parsed = parseEmails(text);
  const send = useMutation({
    mutationFn: () => api.post<{ id: string; email: string }[]>(`/organisations/${org.id}/invitations`, { emails: parsed.valid, role }),
    onSuccess: (rows) => { onInvited(invited + rows.length); setText(""); },
  });
  return (
    <div className="grid gap-4">
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (parsed.valid.length) send.mutate(); }}>
        <Field id="invite-emails" label="Email addresses" hint="Separate with commas or new lines. Up to 50 at a time."
          error={parsed.invalid.length ? `Not an email: ${parsed.invalid.slice(0, 3).join(", ")}` : send.error ? errorMessage(send.error) : undefined}>
          <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={"priya@company.com, ravi@company.com"} />
        </Field>
        <div className="flex flex-wrap items-end gap-3">
          <Field id="invite-role" label="Default role">
            <NativeSelect value={role} onChange={(e) => setRole(e.target.value as typeof role)} className="w-40">
              <option value="member">Member</option>
              {isOwner && <option value="admin">Admin</option>}
              <option value="guest">Guest</option>
            </NativeSelect>
          </Field>
          <Button type="submit" loading={send.isPending} disabled={!parsed.valid.length || parsed.valid.length > 50}>
            Send {parsed.valid.length || ""} invitation{parsed.valid.length === 1 ? "" : "s"}
          </Button>
        </div>
        <p aria-live="polite" className="text-sm text-[var(--success)]">{invited > 0 ? `${invited} invitation${invited === 1 ? "" : "s"} sent.` : ""}</p>
      </form>
      <div className="grid gap-2 border-t border-[var(--border)] pt-4">
        <h2 className="text-sm font-semibold">Or share the join code</h2>
        {code ? (
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded-md bg-[var(--surface-2)] px-3 py-1.5 font-mono tracking-[0.15em]">{code}</code>
            <CopyButton text={code} label="Copy code" />
          </div>
        ) : (
          <p className="text-sm text-[var(--muted)]">Create or rotate a code in <Link className="underline" href={`/o/${org.slug}/members`}>organisation members</Link> after setup.</p>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ step 7
interface Preset { id: string; name: string; builtin: boolean; layout: DashLayout }
const SHOWN_PRESETS = ["overview", "focus", "money-heavy"];

export function LayoutStep({ data, creating, createError, onRetry, onRename, selected, onSelect, widgetTitles }: {
  data: WizardData; creating: boolean; createError: unknown; onRetry: () => void; onRename: () => void;
  selected: string | null; onSelect: (p: Preset) => void; widgetTitles: Map<string, string>;
}) {
  const ws = data.workspace;
  const presets = useQuery({
    queryKey: ["workspace", ws?.id, "dashboard", "presets"],
    queryFn: () => api.get<Preset[]>(`/workspaces/${ws!.id}/dashboard/presets`),
    enabled: !!ws,
  });
  if (createError) {
    const conflict = createError instanceof ApiError && createError.status === 409;
    return (
      <div role="alert" className="grid gap-3 rounded-md border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm">
        <p className="flex items-center gap-2 font-medium text-[var(--danger)]"><AlertCircle className="size-4" aria-hidden /> We couldn't create your workspace</p>
        <p>{errorMessage(createError)}</p>
        <div className="flex gap-2">
          {conflict ? <Button size="sm" onClick={onRename}>Choose another name</Button> : <Button size="sm" onClick={onRetry}>Try again</Button>}
        </div>
      </div>
    );
  }
  if (creating || !ws || presets.isLoading) {
    return (
      <div className="grid gap-3" aria-busy="true">
        <p className="text-sm text-[var(--muted)]">{creating || !ws ? "Creating your workspace…" : "Preparing layouts…"}</p>
        <div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}</div>
      </div>
    );
  }
  if (presets.error) return <p role="alert" className="text-sm text-[var(--danger)]">{errorMessage(presets.error)} <button className="underline" onClick={() => presets.refetch()}>Try again</button></p>;
  const shown = (presets.data ?? []).filter((p) => SHOWN_PRESETS.includes(p.id));
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2 text-sm text-[var(--muted)]">Built from the modules you chose. You can rearrange everything later.</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {shown.map((p) => {
          const on = selected === p.id;
          return (
            <label key={p.id} className={cn("grid cursor-pointer gap-2 rounded-[var(--radius-lg)] border bg-[var(--surface)] p-3 transition-shadow hover:shadow-[var(--shadow-lg)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)] motion-reduce:transition-none",
              on ? "border-[var(--accent)] ring-1 ring-[var(--accent)]" : "border-[var(--border)]")}>
              <input type="radio" name="preset" value={p.id} checked={on} onChange={() => onSelect(p)} className="sr-only" />
              <LayoutThumbnail items={p.layout.items} titles={widgetTitles} />
              <span className="text-sm font-medium">{p.name}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

// ------------------------------------------------------------------ step 8
export function DoneStep({ name }: { name: string }) {
  const reduce = useReducedMotion();
  const pico = useUi((s) => s.picoEnabled);
  return (
    <div className="grid justify-items-center gap-4 py-4 text-center">
      {pico ? (
        <motion.div initial={reduce ? { opacity: 0 } : { y: 20, opacity: 0, rotate: -8 }}
          animate={reduce ? { opacity: 1 } : { y: [20, -12, 0], opacity: 1, rotate: [-8, 6, 0] }}
          transition={{ duration: reduce ? 0.15 : 0.8, ease: "easeOut" }}>
          <Pico size={120} mood="high-five" />
        </motion.div>
      ) : <Briefcase className="size-12 text-[var(--accent)]" aria-hidden />}
      <p className="max-w-sm text-[var(--muted)]"><strong className="text-[var(--fg)]">{name}</strong> is ready. {pico ? "Pico will show you three things worth knowing." : "We'll show you three things worth knowing."}</p>
    </div>
  );
}
