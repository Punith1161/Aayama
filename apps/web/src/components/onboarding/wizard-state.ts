/** Onboarding wizard state (§2). Persisted server-side via PUT /onboarding as `{ step, data }`. */
import type { OrgRole } from "@/sdk/types";
import { canManageOrg } from "@/lib/org-types";
import { TEMPLATE_DEFAULT_NAME, type Template, type WorkspaceType } from "@/lib/module-selection";

export type StepId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface WizardOrg {
  mode: "create" | "join" | "existing";
  id: string;
  name: string;
  slug: string;
  role: OrgRole;
  /** Joined with an approval-required code: not usable until an admin approves. */
  pending?: boolean;
  /** Workspaces granted by the join code (join mode only). */
  granted?: { id: string; name: string; slug: string }[];
}

export interface WizardData {
  template: Template | null;
  name: string;
  nameTouched: boolean;
  modules: string[] | null;
  modulesTouched: boolean;
  org: WizardOrg | null;
  /** The user skipped the organisation step (so there is nobody to invite). */
  orgSkipped: boolean;
  invited: number;
  workspace: { id: string; slug: string; name: string } | null;
  layout: string | null;
  createKey: string | null;
}

export const EMPTY: WizardData = {
  template: null, name: "", nameTouched: false, modules: null, modulesTouched: false,
  org: null, orgSkipped: false, invited: 0, workspace: null, layout: null, createKey: null,
};

export const STEP_TITLES: Record<StepId, string> = {
  1: "Your account",
  2: "How will you use Aayama?",
  3: "Name your workspace",
  4: "Choose modules",
  5: "Organisation",
  6: "Invite people",
  7: "Pick a starting layout",
  8: "You're all set",
};

/** Restore persisted data defensively: unknown or malformed fields fall back to defaults. */
export function restore(raw: unknown): WizardData {
  if (!raw || typeof raw !== "object") return { ...EMPTY };
  const r = raw as Partial<WizardData>;
  const tpl = ["personal", "office", "freelance", "other"].includes(r.template as string) ? (r.template as Template) : null;
  return {
    ...EMPTY,
    template: tpl,
    name: typeof r.name === "string" ? r.name.slice(0, 60) : "",
    nameTouched: !!r.nameTouched,
    modules: Array.isArray(r.modules) ? r.modules.filter((m): m is string => typeof m === "string") : null,
    modulesTouched: !!r.modulesTouched,
    org: r.org && typeof r.org === "object" && typeof r.org.id === "string" ? r.org : null,
    orgSkipped: !!r.orgSkipped,
    invited: typeof r.invited === "number" ? r.invited : 0,
    workspace: r.workspace && typeof r.workspace === "object" && typeof r.workspace.id === "string" ? r.workspace : null,
    layout: typeof r.layout === "string" ? r.layout : null,
    createKey: typeof r.createKey === "string" ? r.createKey : null,
  };
}

export function orgUsable(org: WizardOrg | null): org is WizardOrg {
  return !!org && !org.pending && canManageOrg(org.role);
}

/** The workspace becomes an organisation workspace only with an org the user may create workspaces in. */
export function workspaceType(d: WizardData): WorkspaceType {
  return d.template === "office" && orgUsable(d.org) ? "organisation" : "personal";
}

/**
 * Which steps the user walks through. Step 1 (account) is always skipped automatically.
 * Organisation + invite steps only appear for Office / Team; invite only when you can invite.
 * `fixedOrg`: `?org=` was given, so the organisation step is already answered.
 */
export function visibleSteps(d: WizardData, opts: { fixedOrg?: boolean } = {}): StepId[] {
  const steps: StepId[] = [2, 3, 4];
  if (d.template === "office") {
    if (!opts.fixedOrg) steps.push(5);
    if (d.org === null ? !opts.fixedOrg && !d.orgSkipped : orgUsable(d.org)) steps.push(6);
  }
  steps.push(7, 8);
  return steps;
}

export function nextStep(current: StepId, d: WizardData, opts?: { fixedOrg?: boolean }): StepId {
  const steps = visibleSteps(d, opts);
  return steps.find((s) => s > current) ?? 8;
}

export function prevStep(current: StepId, d: WizardData, opts?: { fixedOrg?: boolean }): StepId | null {
  const steps = visibleSteps(d, opts);
  return [...steps].reverse().find((s) => s < current) ?? null;
}

/** Clamp a resumed step to one that is visible and reachable with the data we have. */
export function resumeStep(step: number, d: WizardData, opts?: { fixedOrg?: boolean }): StepId {
  const steps = visibleSteps(d, opts);
  let s = (steps.includes(step as StepId) ? step : steps.find((x) => x >= step) ?? 2) as StepId;
  if (!d.template) s = 2;
  else if (s > 3 && !d.name.trim()) s = 3;
  else if (s > 4 && !(d.modules?.length)) s = 4;
  if (s === 8 && !d.workspace) s = 7;
  return s;
}

export function defaultName(t: Template | null) {
  return t ? TEMPLATE_DEFAULT_NAME[t] : "";
}

/** Parse pasted emails (comma, semicolon, whitespace or newline separated). */
export function parseEmails(text: string): { valid: string[]; invalid: string[] } {
  const parts = text.split(/[\s,;]+/).map((s) => s.trim().replace(/^<|>$/g, "")).filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const p of parts) {
    const e = p.toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { if (!valid.includes(e)) valid.push(e); }
    else invalid.push(p);
  }
  return { valid, invalid };
}
