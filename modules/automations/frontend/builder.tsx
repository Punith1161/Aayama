"use client";
import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, DialogFooter, Field, Input, Label, NativeSelect, Switch, Textarea } from "@aayama/ui";
import { ApiError, Icon, newIdempotencyKey, toast, type WorkspaceInfo } from "@aayama/sdk";
import {
  automationsApi, fromFlat, toFlat, type Catalogue, type FlatCondition, type Leaf, type Op, type ParamSpec, type Rule,
  type RuleInput, type TestResult,
} from "./api";

const OPS: { value: Op; label: string }[] = [
  { value: "eq", label: "equals" }, { value: "ne", label: "does not equal" }, { value: "in", label: "is one of" },
  { value: "contains", label: "contains" }, { value: "gt", label: ">" }, { value: "gte", label: "≥" },
  { value: "lt", label: "<" }, { value: "lte", label: "≤" }, { value: "exists", label: "is set" },
];
const FIELD_HINTS = ["type", "actor_id", "payload.title", "payload.name", "payload.status", "payload.priority",
  "payload.project_id", "payload.assignee_id", "payload.to", "payload.amount_minor"];

function coerce(s: string): unknown {
  const t = s.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t !== "" && !Number.isNaN(Number(t))) return Number(t);
  return t;
}
function parseValue(op: Op, text: string): unknown {
  if (op === "exists") return undefined;
  if (op === "in") return text.split(",").map((x) => coerce(x)).filter((x) => x !== "");
  return coerce(text);
}
function valueText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
  return String(v);
}

function ConditionEditor({ value, onChange }: { value: FlatCondition; onChange: (v: FlatCondition) => void }) {
  const [texts, setTexts] = React.useState<string[]>(() => value.rows.map((r) => valueText(r.value)));
  const setRow = (i: number, patch: Partial<Leaf>, text?: string) => {
    const rows = value.rows.map((r, j) => (j === i ? { ...r, ...patch } : r));
    if (text !== undefined) setTexts((t) => t.map((x, j) => (j === i ? text : x)));
    onChange({ ...value, rows });
  };
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 flex items-center gap-2 text-sm font-medium">
        If
        {value.rows.length > 1 && (
          <NativeSelect aria-label="Match" className="h-8 w-auto" value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as "all" | "any" })}>
            <option value="all">all conditions match</option>
            <option value="any">any condition matches</option>
          </NativeSelect>
        )}
      </legend>
      {value.rows.length === 0 && <p className="text-sm text-[var(--muted)]">Always — every matching event runs the action.</p>}
      <datalist id="automation-fields">{FIELD_HINTS.map((f) => <option key={f} value={f} />)}</datalist>
      {value.rows.map((row, i) => (
        <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)_auto]">
          <Input aria-label={`Condition ${i + 1} field`} list="automation-fields" placeholder="payload.priority" value={row.field}
            onChange={(e) => setRow(i, { field: e.target.value })} />
          <NativeSelect aria-label={`Condition ${i + 1} operator`} value={row.op}
            onChange={(e) => { const op = e.target.value as Op; setRow(i, { op, value: parseValue(op, texts[i] ?? "") }); }}>
            {OPS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </NativeSelect>
          {row.op === "exists" ? <span /> : (
            <Input aria-label={`Condition ${i + 1} value`} placeholder={row.op === "in" ? "high, urgent" : "value"} value={texts[i] ?? ""}
              onChange={(e) => setRow(i, { value: parseValue(row.op, e.target.value) }, e.target.value)} />
          )}
          <Button type="button" variant="ghost" size="icon" aria-label={`Remove condition ${i + 1}`}
            onClick={() => { setTexts((t) => t.filter((_, j) => j !== i)); onChange({ ...value, rows: value.rows.filter((_, j) => j !== i) }); }}>
            <Icon name="trash" />
          </Button>
        </div>
      ))}
      <div>
        <Button type="button" variant="secondary" size="sm" onClick={() => { setTexts((t) => [...t, ""]); onChange({ ...value, rows: [...value.rows, { field: "payload.", op: "eq", value: "" }] }); }}>
          <Icon name="plus" /> Add condition
        </Button>
      </div>
    </fieldset>
  );
}

function ParamsForm({ schema, value, onChange }: { schema: Record<string, ParamSpec>; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void }) {
  const entries = Object.entries(schema);
  if (entries.length === 0) return <p className="text-sm text-[var(--muted)]">This action has no settings.</p>;
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <div className="grid gap-3">
      {entries.map(([k, spec]) => {
        const id = `param-${k}`;
        const label = `${spec.title}${spec.required ? " *" : ""}`;
        const v = value[k];
        if (spec.type === "boolean") {
          return (
            <div key={k} className="flex items-center gap-2">
              <Switch id={id} checked={!!v} onCheckedChange={(c) => set(k, c)} />
              <Label htmlFor={id}>{label}</Label>
            </div>
          );
        }
        if (spec.enum || spec.type === "enum") {
          return (
            <Field key={k} id={id} label={label} hint={spec.description}>
              <NativeSelect value={String(v ?? "")} onChange={(e) => set(k, e.target.value)}>
                <option value="">Choose…</option>
                {(spec.enum ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </NativeSelect>
            </Field>
          );
        }
        if (spec.type === "number") {
          return (
            <Field key={k} id={id} label={label} hint={spec.description}>
              <Input inputMode="decimal" value={v === undefined || v === null ? "" : String(v)}
                onChange={(e) => { const t = e.target.value; set(k, t === "" ? undefined : Number.isNaN(Number(t)) ? t : Number(t)); }} />
            </Field>
          );
        }
        return (
          <Field key={k} id={id} label={label} hint={spec.description}>
            {k === "body" ? <Textarea value={String(v ?? "")} onChange={(e) => set(k, e.target.value)} />
              : <Input value={String(v ?? "")} onChange={(e) => set(k, e.target.value)} />}
          </Field>
        );
      })}
    </div>
  );
}

function defaults(schema: Record<string, ParamSpec>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(schema).filter(([, s]) => s.default !== undefined).map(([k, s]) => [k, s.default]));
}

export function RuleBuilder({ workspace: ws, catalogue, rule, onDone }: { workspace: WorkspaceInfo; catalogue: Catalogue; rule?: Rule; onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState(rule?.name ?? "");
  const [enabled, setEnabled] = React.useState(rule?.enabled ?? true);
  const [trigger, setTrigger] = React.useState(rule?.trigger_type ?? catalogue.triggers[0]?.key ?? "");
  const flat = toFlat(rule?.condition ?? {});
  const [cond, setCond] = React.useState<FlatCondition>(flat ?? { mode: "all", rows: [] });
  const [rawCond, setRawCond] = React.useState<string | null>(flat ? null : JSON.stringify(rule?.condition ?? {}, null, 2));
  const [actionKey, setActionKey] = React.useState(rule?.action_key ?? catalogue.actions.find((a) => a.enabled)?.key ?? "");
  const action = catalogue.actions.find((a) => a.key === actionKey);
  const [params, setParams] = React.useState<Record<string, unknown>>(rule?.action_params ?? defaults(action?.params_schema ?? {}));
  const [sample, setSample] = React.useState('{\n  "title": "Example",\n  "priority": "high"\n}');
  const [test, setTest] = React.useState<TestResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [idem] = React.useState(newIdempotencyKey);

  const triggerKnown = catalogue.triggers.some((t) => t.key === trigger);
  const build = (): RuleInput => {
    let condition = fromFlat(cond);
    if (rawCond !== null) condition = JSON.parse(rawCond || "{}");
    const cleaned = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== ""));
    return { name: name.trim(), enabled, trigger_type: trigger.trim(), condition, action_key: actionKey, action_params: cleaned };
  };
  const problem = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof SyntaxError ? `Invalid JSON: ${e.message}` : "Something went wrong");

  const save = useMutation({
    mutationFn: async () => {
      const body = build();
      return rule ? automationsApi.update(ws.id, rule.id, body) : automationsApi.create(ws.id, body, idem);
    },
    onSuccess: () => {
      toast.success(rule ? "Rule updated" : "Rule created");
      qc.invalidateQueries({ queryKey: ["workspace", ws.id, "automations"] });
      onDone();
    },
    onError: (e) => setError(problem(e)),
  });
  const runTest = useMutation({
    mutationFn: async () => automationsApi.dryRun(ws.id, build(), JSON.parse(sample || "{}")),
    onSuccess: (r) => { setTest(r); setError(null); },
    onError: (e) => { setTest(null); setError(problem(e)); },
  });

  return (
    <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); setError(null); save.mutate(); }}>
      <Field id="rule-name" label="Name"><Input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Tell me about urgent tasks" /></Field>

      <section className="grid min-w-0 gap-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3">
        <Label htmlFor="rule-trigger">When</Label>
        <NativeSelect id="rule-trigger" value={triggerKnown ? trigger : "__custom"} onChange={(e) => setTrigger(e.target.value === "__custom" ? "" : e.target.value)}>
          {catalogue.triggers.map((t) => <option key={t.key} value={t.key}>{t.module_name}: {t.key}</option>)}
          <option value="__custom">Other event…</option>
        </NativeSelect>
        {!triggerKnown && <Input aria-label="Event type" placeholder="thing.happened@1" value={trigger} onChange={(e) => setTrigger(e.target.value)} />}
      </section>

      <section className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3">
        {rawCond === null ? <ConditionEditor value={cond} onChange={setCond} /> : (
          <Field id="rule-cond-json" label="If (JSON condition)" hint="This condition is nested; edit it as JSON.">
            <Textarea className="font-mono text-xs" rows={8} value={rawCond} onChange={(e) => setRawCond(e.target.value)} />
          </Field>
        )}
      </section>

      <section className="grid gap-3 rounded-[var(--radius-md)] border border-[var(--border)] p-3">
        <Field id="rule-action" label="Then">
          <NativeSelect value={actionKey} onChange={(e) => {
            const a = catalogue.actions.find((x) => x.key === e.target.value);
            setActionKey(e.target.value); setParams(defaults(a?.params_schema ?? {}));
          }}>
            {catalogue.actions.map((a) => <option key={a.key} value={a.key} disabled={!a.enabled}>{a.title} ({a.module_name}){a.enabled ? "" : " — module off"}</option>)}
          </NativeSelect>
        </Field>
        {action && <ParamsForm schema={action.params_schema} value={params} onChange={setParams} />}
        <p className="text-xs text-[var(--muted)]">Text fields accept placeholders like <code>{"{{payload.title}}"}</code> or <code>{"{{actor_id}}"}</code>.</p>
      </section>

      <section className="grid gap-2 rounded-[var(--radius-md)] border border-dashed border-[var(--border)] p-3">
        <Field id="rule-sample" label="Test with a sample payload" hint="Dry run only — nothing is sent.">
          <Textarea className="font-mono text-xs" rows={5} value={sample} onChange={(e) => setSample(e.target.value)} />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" loading={runTest.isPending} onClick={() => runTest.mutate()}>Test rule</Button>
          {test && (
            <span role="status" className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <Badge tone={test.would_run ? "success" : "warning"}>{test.would_run ? "Would run" : "Would not run"}</Badge>
              {test.reason && <span className="min-w-0 text-[var(--muted)] [overflow-wrap:anywhere]">{test.reason}</span>}
            </span>
          )}
        </div>
        {test?.would_run && <pre className="overflow-x-auto rounded bg-[var(--surface-2)] p-2 text-xs">{JSON.stringify(test.params, null, 2)}</pre>}
      </section>

      <div className="flex items-center gap-2">
        <Switch id="rule-enabled" checked={enabled} onCheckedChange={setEnabled} />
        <Label htmlFor="rule-enabled">Enabled</Label>
      </div>
      {error && <p role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" loading={save.isPending} disabled={!name.trim() || !trigger.trim() || !actionKey}>{rule ? "Save rule" : "Create rule"}</Button>
      </DialogFooter>
    </form>
  );
}
