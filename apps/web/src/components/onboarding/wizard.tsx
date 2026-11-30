"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, LogOut } from "lucide-react";
import { Button, cn } from "@aayama/ui";
import { api, newIdempotencyKey } from "@/sdk/api";
import { qk, useMe } from "@/sdk/hooks";
import type { Me, WorkspaceInfo } from "@/sdk/types";
import { MODULE_MANIFESTS } from "@/generated/modules";
import { supabase } from "@/lib/supabase";
import { LiveRegion, useAnnouncer, useDocumentTitle } from "@/lib/a11y";
import {
  availableModules, intendedType, recommendedModules, restrictToType, toggleModule, type CatalogueModule, type Template,
} from "@/lib/module-selection";
import { canManageOrg } from "@/lib/org-types";
import type { DashLayout } from "@/components/dashboard/dashboard";
import { InvitationsBanner } from "./invitations-banner";
import { DoneStep, InviteStep, LayoutStep, ModulesStep, NameStep, OrgStep, TemplateStep } from "./steps";
import {
  EMPTY, STEP_TITLES, defaultName, nextStep, orgUsable, prevStep, restore, resumeStep, visibleSteps, workspaceType,
  type StepId, type WizardData,
} from "./wizard-state";

const STEP_DESCRIPTIONS: Partial<Record<StepId, string>> = {
  2: "Pick the closest fit. It only pre-selects modules and a starting layout.",
  3: "Give it a name you'll recognise. It becomes part of the URL.",
  4: "Choose what this workspace needs. You can add or remove modules any time.",
  5: "Create an organisation for your team, or join one with a code.",
  6: "Optional — invite colleagues now or later.",
  7: "Choose a starting dashboard.",
};

function useCatalogue() {
  return useQuery({
    queryKey: ["modules-catalogue"],
    queryFn: () => api.get<CatalogueModule[]>("/modules"),
    staleTime: 5 * 60_000,
    retry: 1,
  });
}

function ProgressBar({ index, total }: { index: number; total: number }) {
  const reduce = useReducedMotion();
  const pct = Math.round((index / total) * 100);
  return (
    <div role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={index} aria-valuetext={`Step ${index} of ${total}`}
      className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
      <motion.div className="h-full rounded-full bg-[var(--accent)]" initial={false} animate={{ width: `${pct}%` }}
        transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 120, damping: 20 }} />
    </div>
  );
}

export function OnboardingWizard() {
  const { data: me } = useMe();
  if (!me) return null;
  return <Wizard me={me} />;
}

function Wizard({ me }: { me: Me }) {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const reduce = useReducedMotion();
  const fresh = params.get("new") === "1" || !!me.onboarding.completed_at;
  const fixed = React.useMemo(() => {
    const id = params.get("org");
    const o = id ? me.organisations.find((x) => x.id === id || x.slug === id) : undefined;
    return o && canManageOrg(o.role) ? o : null;
  }, [params, me.organisations]);
  const opts = React.useMemo(() => ({ fixedOrg: !!fixed }), [fixed]);

  const [data, setData] = React.useState<WizardData>(() => {
    const base = fresh ? { ...EMPTY } : restore(me.onboarding.data);
    if (fixed) {
      base.template = base.template ?? "office";
      base.org = { mode: "existing", id: fixed.id, name: fixed.name, slug: fixed.slug, role: fixed.role };
    }
    if (base.template && !base.name) base.name = defaultName(base.template);
    return base;
  });
  const [step, setStep] = React.useState<StepId>(() => fresh ? 2 : resumeStep(me.onboarding.step, data, opts));
  const [newCode, setNewCode] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  const [msg, announce] = useAnnouncer();
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  const catalogue = useCatalogue();
  const cat: CatalogueModule[] = React.useMemo(() => catalogue.data ?? (catalogue.isError ? MODULE_MANIFESTS : []), [catalogue.data, catalogue.isError]);
  const titles = React.useMemo(() => new Map(cat.flatMap((m) => (m.widgets ?? []).map((w) => [w.id, w.title] as const))), [cat]);
  const wsTypeIntended = data.template ? intendedType(data.template) : "personal";
  const pickable = availableModules(cat, wsTypeIntended);
  const recommended = data.template ? recommendedModules(cat, data.template, wsTypeIntended) : [];

  // Initialise module selection from the template's recommendations until the user edits it.
  React.useEffect(() => {
    if (!cat.length || !data.template || data.modulesTouched || data.workspace) return;
    const rec = recommendedModules(cat, data.template, intendedType(data.template));
    const fallback = rec.length ? rec : availableModules(cat, intendedType(data.template)).slice(0, 1).map((m) => m.key);
    setData((d) => (JSON.stringify(d.modules) === JSON.stringify(fallback) ? d : { ...d, modules: fallback }));
  }, [cat, data.template, data.modulesTouched, data.workspace]);

  const save = useMutation({
    mutationFn: (body: { step: StepId; data: WizardData }) => api.put("/onboarding", body),
  });
  const persist = React.useCallback((s: StepId, d: WizardData) => { if (!fresh) save.mutate({ step: s, data: d }); }, [fresh, save]);

  const steps = visibleSteps(data, opts);
  const index = Math.max(1, steps.indexOf(step) + 1);
  const title = STEP_TITLES[step];
  useDocumentTitle(`Set up · ${title}`);

  // Focus the heading and announce on every step change (§2 accessibility).
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) { first.current = false; announce(`Step ${index} of ${steps.length}: ${title}`); return; }
    headingRef.current?.focus();
    announce(`Step ${index} of ${steps.length}: ${title}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const go = (s: StepId, d: WizardData = data) => { setNote(null); setStep(s); persist(s, d); };
  const update = (patch: Partial<WizardData>) => setData((d) => ({ ...d, ...patch }));

  // ---------------------------------------------------------------- workspace creation (step 7)
  const create = useMutation({
    mutationFn: async (d: WizardData) => {
      const type = workspaceType(d);
      const body = {
        name: d.name.trim(), template: d.template ?? "other", org_id: type === "organisation" ? d.org!.id : null,
        modules: restrictToType(d.modules ?? [], cat, type),
      };
      return api.post<WorkspaceInfo>("/workspaces", body, { idempotencyKey: d.createKey ?? undefined });
    },
    onSuccess: async (ws, d) => {
      const next = { ...d, workspace: { id: ws.id, slug: ws.slug, name: ws.name } };
      setData(next);
      persist(7, next);
      announce(`Workspace ${ws.name} created.`);
      await qc.invalidateQueries({ queryKey: qk.me });
    },
  });
  const startedCreate = React.useRef(false);
  React.useEffect(() => {
    if (step !== 7 || data.workspace || startedCreate.current || !cat.length) return;
    startedCreate.current = true;
    const d = data.createKey ? data : { ...data, createKey: newIdempotencyKey() };
    if (d !== data) setData(d);
    create.mutate(d);
  }, [step, data, cat.length, create]);

  const applyLayout = useMutation({
    mutationFn: ({ wsId, layout }: { wsId: string; layout: DashLayout }) =>
      api.put(`/workspaces/${wsId}/dashboard/layout`, { items: layout.items, md: layout.md ?? null, sm_order: layout.sm_order ?? [], hidden: layout.hidden ?? [] }),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ["workspace", v.wsId] }),
  });

  // ---------------------------------------------------------------- done (step 8)
  const complete = useMutation({ mutationFn: () => api.post("/onboarding/complete") });
  const completedOnce = React.useRef(false);
  React.useEffect(() => {
    if (step !== 8 || completedOnce.current) return;
    completedOnce.current = true;
    complete.mutate();
    try { localStorage.setItem("aayama.tour", "pending"); } catch { /* storage unavailable */ }
  }, [step, complete]);

  const finishTo = async (slug: string) => {
    if (!completedOnce.current) {
      completedOnce.current = true;
      try { await complete.mutateAsync(); } catch { /* the workspace exists either way */ }
      try { localStorage.setItem("aayama.tour", "pending"); } catch { /* storage unavailable */ }
    }
    await qc.invalidateQueries({ queryKey: qk.me });
    router.push(`/w/${slug}`);
  };

  // ---------------------------------------------------------------- navigation rules
  const canContinue = (() => {
    switch (step) {
      case 2: return !!data.template;
      case 3: return data.name.trim().length > 0 && data.name.length <= 60;
      case 4: return (data.modules?.length ?? 0) > 0;
      case 7: return !!data.workspace && !applyLayout.isPending;
      default: return true;
    }
  })();
  const skippable = step === 2 || step === 5 || step === 6 || step === 7;
  const back = prevStep(step, data, opts);

  const onContinue = () => {
    if (!canContinue) return;
    if (step === 8) { if (data.workspace) void finishTo(data.workspace.slug); return; }
    if (step === 5 && !data.org) { onSkip(); return; }
    go(nextStep(step, data, opts));
  };
  const onSkip = () => {
    if (step === 2) {
      const d = { ...data, template: "other" as Template, name: data.nameTouched ? data.name : defaultName("other") };
      setData(d); go(3, d); return;
    }
    if (step === 5) {
      const d = { ...data, org: null, orgSkipped: true };
      setData(d); go(7, d); return; // no org → nothing to invite to
    }
    go(nextStep(step, data, opts));
  };

  const body = (() => {
    switch (step) {
      case 2: return <TemplateStep value={data.template} onChange={(t) => update({
        template: t, name: data.nameTouched && data.name ? data.name : defaultName(t),
        ...(data.modulesTouched ? {} : { modules: null }),
        ...(t !== "office" && data.org?.mode === "existing" && !fixed ? { org: null } : {}),
      })} />;
      case 3: return <NameStep name={data.name} locked={data.workspace ? { slug: data.workspace.slug } : undefined}
        onChange={(n) => update({ name: n, nameTouched: true })} />;
      case 4: return <ModulesStep modules={pickable} selected={data.modules ?? []} recommended={recommended} note={note}
        loading={catalogue.isLoading} locked={!!data.workspace}
        onToggle={(key, on) => {
          const r = toggleModule(data.modules ?? [], key, on, cat);
          update({ modules: r.selected, modulesTouched: true });
          setNote(r.note);
        }} />;
      case 5: return <OrgStep me={me} org={data.org} newCode={newCode} onCode={setNewCode}
        onChosen={(o) => { const d = { ...data, org: o, orgSkipped: false }; setData(d); persist(5, d); if (o) announce(o.pending ? "Request sent to the organisation admins." : `Organisation ${o.name} selected.`); }}
        onFinishWithWorkspace={(slug) => void finishTo(slug)} />;
      case 6: return orgUsable(data.org)
        ? <InviteStep org={data.org} isOwner={data.org.role === "owner"} code={newCode} invited={data.invited} onInvited={(n) => update({ invited: n })} />
        : <p className="text-sm text-[var(--muted)]">There's no organisation to invite people to yet.</p>;
      case 7: return <LayoutStep data={data} creating={create.isPending} createError={create.error}
        onRetry={() => { create.reset(); startedCreate.current = false; setData((d) => ({ ...d })); }}
        onRename={() => { create.reset(); startedCreate.current = false; go(3); }}
        selected={data.layout} widgetTitles={titles}
        onSelect={(p) => {
          update({ layout: p.id });
          announce(`${p.name} layout selected.`);
          if (data.workspace) applyLayout.mutate({ wsId: data.workspace.id, layout: p.layout });
        }} />;
      case 8: return <DoneStep name={data.workspace?.name ?? data.name} />;
      default: return null;
    }
  })();

  const motionProps = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.12 } }
    : { initial: { opacity: 0, x: 24 }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: -24 }, transition: { duration: 0.2 } };

  return (
    <main id="main" className="mx-auto grid min-h-dvh w-full max-w-3xl content-start gap-6 px-4 py-6 sm:py-10">
      <LiveRegion message={msg} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--muted)]">
        <span className="font-semibold text-[var(--fg)]">Aayama</span>
        <span className="flex items-center gap-2">
          Signed in as <strong className="font-medium text-[var(--fg)]">{me.user.email}</strong>
          <Button variant="ghost" size="sm" onClick={() => supabase().auth.signOut()} aria-label="Sign out"><LogOut /></Button>
        </span>
      </div>

      {step === 2 && <InvitationsBanner invitations={me.invitations} />}

      <nav aria-label="Setup progress" className="grid gap-2">
        <div className="flex items-center justify-between text-xs text-[var(--muted)]">
          <span>Step {index} of {steps.length}</span>
          {save.isError && <span role="status" className="text-[var(--warning)]">Progress not saved — we'll retry on the next step.</span>}
        </div>
        <ProgressBar index={index} total={steps.length} />
        <ol className="hidden flex-wrap gap-1 sm:flex">
          {steps.map((s, i) => {
            const done = s < step;
            const current = s === step;
            return (
              <li key={s}>
                <button type="button" disabled={!done || step === 8} onClick={() => go(s)} aria-current={current ? "step" : undefined}
                  className={cn("flex items-center gap-1 rounded-full px-2 py-0.5 text-xs", current ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-strong)]" : done ? "text-[var(--fg-2)] hover:bg-[var(--surface-2)]" : "text-[var(--muted)]")}>
                  {done ? <Check className="size-3" aria-hidden /> : <span aria-hidden>{i + 1}.</span>} {STEP_TITLES[s]}
                  {done && <span className="sr-only">(completed, go back)</span>}
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <AnimatePresence mode="wait" initial={false}>
        <motion.section key={step} {...motionProps} aria-labelledby="step-title" className="grid gap-5">
          <header className="grid gap-1">
            <h1 id="step-title" ref={headingRef} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">{title}</h1>
            {STEP_DESCRIPTIONS[step] && <p className="text-sm text-[var(--muted)]">{STEP_DESCRIPTIONS[step]}</p>}
          </header>
          {body}
        </motion.section>
      </AnimatePresence>

      <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg)] px-4 py-3">
        <div>
          {back && step !== 8 && <Button variant="ghost" onClick={() => go(back)}><ArrowLeft /> Back</Button>}
        </div>
        <div className="flex gap-2">
          {skippable && <Button variant="ghost" onClick={onSkip} disabled={step === 7 && !data.workspace}>Skip for now</Button>}
          <Button onClick={onContinue} disabled={!canContinue} loading={step === 8 && complete.isPending} data-testid="wizard-continue">
            {step === 8 ? `Open ${data.workspace?.name ?? "workspace"}` : "Continue"} <ArrowRight />
          </Button>
        </div>
      </div>
    </main>
  );
}
