"use client";
import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button, Checkbox, Dialog, DialogContent, DialogFooter, Field, Input, Label, Textarea, DateInput } from "@aayama/ui";
import { ApiError, EntityPicker, Icon, newIdempotencyKey, toast, type EntitySummary, type WorkspaceInfo } from "@aayama/sdk";
import { fmtMinutes, isoDate, parseDuration, wk, worklogsApi, type Worklog } from "./api";

export interface Target { type: "task" | "project"; id: string; title: string }

export function TargetPicker({ ws, value, onChange, fixedProject }: {
  ws: WorkspaceInfo; value: Target | null; onChange: (t: Target | null) => void; fixedProject?: boolean;
}) {
  return value ? (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 justify-self-start rounded-md border border-[var(--border)] px-2 py-1 text-sm">
      <Icon name={value.type === "task" ? "check-square" : "folder-kanban"} className="shrink-0 text-[var(--muted)]" />
      <span className="min-w-0 truncate" title={value.title}>{value.title}</span>
      {!fixedProject && (
        <button type="button" onClick={() => onChange(null)} aria-label="Clear" className="shrink-0 rounded p-0.5 text-[var(--muted)] hover:bg-[var(--surface-2)]"><X className="size-3" /></button>
      )}
    </span>
  ) : (
    <EntityPicker workspace={ws} types={["task", "project"]}
      onPick={(e: EntitySummary) => onChange({ type: e.type === "project" ? "project" : "task", id: e.id, title: e.title })}
      trigger={<Button type="button" variant="secondary" size="sm" className="justify-self-start">Choose a task or project…</Button>} />
  );
}

export function LogTimeDialog({ ws, open, onOpenChange, initial, editing, projectTarget }: {
  ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void;
  initial?: { date?: string; target?: Target | null }; editing?: Worklog | null; projectTarget?: Target;
}) {
  const qc = useQueryClient();
  const seed = React.useCallback(() => ({
    date: editing?.work_date ?? initial?.date ?? isoDate(new Date()),
    duration: editing ? fmtMinutes(editing.minutes).replace(" ", "") : "",
    note: editing?.note ?? "",
    billable: editing?.billable ?? false,
    target: editing
      ? editing.task_id ? { type: "task" as const, id: editing.task_id, title: editing.task_title ?? "Task" }
        : editing.project_id ? { type: "project" as const, id: editing.project_id, title: editing.project_name ?? "Project" } : null
      : initial?.target ?? projectTarget ?? null,
  }), [editing, initial, projectTarget]);
  const [f, setF] = React.useState(seed);
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  React.useEffect(() => { if (open) { setF(seed()); setIdem(newIdempotencyKey()); } }, [open, seed]);
  const minutes = parseDuration(f.duration);
  const durationError = f.duration && (minutes === null || minutes <= 0 || minutes > 1440) ? "Use e.g. 1h30, 45m or 1:15 (max 24h)" : undefined;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        work_date: f.date, minutes, note: f.note, billable: f.billable,
        task_id: f.target?.type === "task" ? f.target.id : null,
        project_id: f.target?.type === "project" ? f.target.id : null,
      };
      return editing ? worklogsApi.update(ws.id, editing.id, body) : worklogsApi.create(ws.id, body, idem);
    },
    onSuccess: (w) => {
      qc.invalidateQueries({ queryKey: wk.all(ws.id) });
      onOpenChange(false);
      toast.success(editing ? "Worklog updated" : `Logged ${fmtMinutes(w.minutes)}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't save the worklog"),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={editing ? "Edit worklog" : "Log time"} description="Time against a task, a project, or the workspace in general.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (minutes && !durationError) save.mutate(); }}>
          <div className="grid gap-1.5">
            <Label>For</Label>
            <TargetPicker ws={ws} value={f.target} onChange={(t) => setF({ ...f, target: t })} fixedProject={!!projectTarget && f.target?.id === projectTarget.id && !editing} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field id="wl-date" label="Date"><DateInput required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
            <Field id="wl-duration" label="Duration" hint="1h30, 45m, 1:15" error={durationError}>
              <Input autoFocus required inputMode="decimal" value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })} placeholder="1h30" />
            </Field>
          </div>
          <Field id="wl-note" label="Note"><Textarea rows={2} maxLength={2000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          <div className="flex items-center gap-2">
            <Checkbox id="wl-billable" checked={f.billable} onCheckedChange={(v) => setF({ ...f, billable: v === true })} />
            <Label htmlFor="wl-billable">Billable</Label>
          </div>
          <DialogFooter><Button type="submit" loading={save.isPending} disabled={!minutes || !!durationError}>{editing ? "Save" : "Log time"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
