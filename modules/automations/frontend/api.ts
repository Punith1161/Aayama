import { api } from "@aayama/sdk";

export type Op = "eq" | "ne" | "in" | "contains" | "gt" | "gte" | "lt" | "lte" | "exists";
export interface Leaf { field: string; op: Op; value?: unknown }
export type Condition = Record<string, unknown>;
export type RunStatus = "success" | "failed" | "skipped";

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  trigger_type: string;
  condition: Condition;
  action_key: string;
  action_params: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  last_run_status: RunStatus | null;
  last_run_at: string | null;
  last_run_error: string | null;
}

export interface RuleInput {
  name: string;
  enabled: boolean;
  trigger_type: string;
  condition: Condition;
  action_key: string;
  action_params: Record<string, unknown>;
}

export interface ParamSpec {
  type: "string" | "number" | "boolean" | "enum" | string;
  title: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  enum?: string[];
}

export interface Catalogue {
  triggers: { key: string; module: string; module_name: string }[];
  actions: { key: string; title: string; module: string; module_name: string; enabled: boolean; params_schema: Record<string, ParamSpec> }[];
}

export interface Run {
  id: string;
  rule_id: string;
  rule_name: string;
  event_id: string;
  event_type: string;
  status: RunStatus;
  result: Record<string, unknown>;
  error: string | null;
  ran_at: string;
}

export interface TestResult { matched: boolean; would_run: boolean; reason: string | null; action_key: string; params: Record<string, unknown> }

const base = (ws: string) => `/workspaces/${ws}/automations`;

export const automationsApi = {
  rules: (ws: string) => api.get<Rule[]>(`${base(ws)}/rules`),
  catalogue: (ws: string) => api.get<Catalogue>(`${base(ws)}/catalogue`),
  create: (ws: string, body: RuleInput, idempotencyKey: string) => api.post<Rule>(`${base(ws)}/rules`, body, { idempotencyKey }),
  update: (ws: string, id: string, body: Partial<RuleInput>) => api.patch<Rule>(`${base(ws)}/rules/${id}`, body),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/rules/${id}`),
  dryRun: (ws: string, rule: RuleInput, payload: Record<string, unknown>) => api.post<TestResult>(`${base(ws)}/dry-run`, { rule, payload }),
  runs: (ws: string, q: { cursor?: string; rule_id?: string; status?: string; limit?: number }) =>
    api.get<{ items: Run[]; next_cursor: string | null }>(`${base(ws)}/runs`, { query: q }),
};

/** Condition editor model: one flat group (all/any) of leaves. Anything richer is shown as JSON. */
export interface FlatCondition { mode: "all" | "any"; rows: Leaf[] }

export function toFlat(c: Condition): FlatCondition | null {
  if (!c || Object.keys(c).length === 0) return { mode: "all", rows: [] };
  const mode = "all" in c ? "all" : "any" in c ? "any" : null;
  if (mode) {
    const rows = c[mode];
    if (Array.isArray(rows) && rows.every((r) => r && typeof r === "object" && "field" in r)) return { mode, rows: rows as Leaf[] };
    return null;
  }
  if ("field" in c) return { mode: "all", rows: [c as unknown as Leaf] };
  return null;
}

export function fromFlat(f: FlatCondition): Condition {
  return f.rows.length === 0 ? {} : { [f.mode]: f.rows };
}
