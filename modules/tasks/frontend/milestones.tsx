"use client";
import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, ProgressBar, Textarea, DateInput } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, KiriEmpty, newIdempotencyKey, toast, usePermission, type ProjectTabProps,
} from "@aayama/sdk";
import { formatDue, isoDate, tasksApi, tk } from "./api";

export function ProjectMilestones({ workspace: ws, project }: ProjectTabProps) {
  const qc = useQueryClient();
  const canManage = usePermission("milestone.manage", { projectId: project.id });
  const key = tk.milestones(ws.id, project.id);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: key, queryFn: () => tasksApi.milestones(ws.id, project.id) });
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState({ title: "", description: "", due_date: "" });
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const refresh = () => { qc.invalidateQueries({ queryKey: tk.all(ws.id) }); qc.invalidateQueries({ queryKey: ["workspace", ws.id, "projects"] }); };
  const create = useMutation({
    mutationFn: () => tasksApi.createMilestone(ws.id, { project_id: project.id, title: form.title.trim(), description: form.description, due_date: form.due_date || undefined }, idem),
    onSuccess: () => { setOpen(false); setForm({ title: "", description: "", due_date: "" }); setIdem(newIdempotencyKey()); refresh(); toast.success("Milestone added"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add milestone"),
  });
  const toggle = useMutation({
    mutationFn: ({ id, completed }: { id: string; completed: boolean }) => tasksApi.updateMilestone(ws.id, id, { completed }),
    onSuccess: refresh,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't update"),
  });
  const remove = useMutation({ mutationFn: (id: string) => tasksApi.removeMilestone(ws.id, id), onSuccess: refresh });
  const today = isoDate(new Date());

  return (
    <div className="grid max-w-3xl gap-4">
      {canManage && <div className="flex justify-end"><Button onClick={() => setOpen(true)}><Plus /> New milestone</Button></div>}
      {isLoading ? <LoadingRows rows={3} /> : error ? <ErrorState error={error} retry={refetch} /> : (data ?? []).length === 0 ? (
        <KiriEmpty icon="milestone" title="No milestones yet"
          description={canManage ? "Milestones group tasks into checkpoints so the team can see progress." : "Project leads can add milestones."}
          action={canManage ? <Button onClick={() => setOpen(true)}><Plus /> Add a milestone</Button> : undefined} />
      ) : (
        <ol className="grid gap-3">
          {data!.map((m) => (
            <li key={m.id}>
              <Card className="grid gap-2 p-4">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-[1_1_12rem]">
                    <p className="line-clamp-2 font-medium [overflow-wrap:anywhere]" title={m.title}>{m.title}</p>
                    {m.description && <p className="line-clamp-3 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">{m.description}</p>}
                  </div>
                  {m.completed_at ? <Badge className="shrink-0" tone="success">Completed</Badge>
                    : m.due_date && m.due_date < today ? <Badge className="shrink-0 tabular-nums" tone="danger">Overdue · {formatDue(m.due_date)}</Badge>
                    : m.due_date ? <Badge className="shrink-0 tabular-nums">Due {formatDue(m.due_date)}</Badge> : null}
                </div>
                <div className="flex items-center gap-2">
                  <ProgressBar value={m.percent} label={`${m.title} progress`} />
                  <span className="w-24 shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-[var(--muted)]">{m.done}/{m.total} tasks</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link className="text-xs text-[var(--accent)] hover:underline" href={`/w/${ws.slug}/projects/${project.slug}/tasks?view=list`}>View tasks</Link>
                  {canManage && (
                    <span className="ml-auto flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: m.id, completed: !m.completed_at })}>
                        {m.completed_at ? <><RotateCcw /> Reopen</> : <><CheckCircle2 /> Mark complete</>}
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label={`Delete ${m.title}`} onClick={() => confirm(`Delete milestone “${m.title}”? Tasks stay.`) && remove.mutate(m.id)}><Trash2 /></Button>
                    </span>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ol>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="New milestone" description={`A checkpoint in ${project.name}.`}>
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (form.title.trim()) create.mutate(); }}>
            <Field id="ms-title" label="Title"><Input autoFocus required maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Public beta" /></Field>
            <Field id="ms-desc" label="Description"><Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <Field id="ms-due" label="Due date"><DateInput value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} /></Field>
            <DialogFooter><Button type="submit" loading={create.isPending} disabled={!form.title.trim()}>Add milestone</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
