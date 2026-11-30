"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Plus } from "lucide-react";
import {
  Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, NativeSelect, ProgressBar, Textarea,
} from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, MemberStack, OwnerAvatar, PageHeader, KiriEmpty, newIdempotencyKey, toast,
  usePermission, type ModulePageProps, type Project, type WorkspaceInfo,
} from "@aayama/sdk";
import { STATUS_LABEL, STATUS_TONE, projectsApi } from "./api";

export function NewProjectDialog({ ws, open, onOpenChange }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [form, setForm] = React.useState({ name: "", description: "", status: "planning", start_date: "", target_date: "" });
  const [idem] = React.useState(newIdempotencyKey);
  const create = useMutation({
    mutationFn: () => projectsApi.create(ws.id, {
      name: form.name.trim(), description: form.description, status: form.status,
      start_date: form.start_date || undefined, target_date: form.target_date || undefined,
    }, idem),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ["workspace", ws.id, "projects"] });
      onOpenChange(false);
      toast.success(`Created ${p.name}`);
      router.push(`/w/${ws.slug}/projects/${p.slug}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't create project"),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New project" description="You'll be the owner. You can add members and transfer ownership later.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (form.name.trim()) create.mutate(); }}>
          <Field id="p-name" label="Name"><Input autoFocus required maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Auth Platform Revamp" /></Field>
          <Field id="p-desc" label="Description"><Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field id="p-status" label="Status">
              <NativeSelect value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </NativeSelect>
            </Field>
            <Field id="p-start" label="Start"><Input type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} /></Field>
            <Field id="p-target" label="Target"><Input type="date" value={form.target_date} onChange={(e) => setForm({ ...form, target_date: e.target.value })} /></Field>
          </div>
          <DialogFooter><Button type="submit" loading={create.isPending} disabled={!form.name.trim()}>Create project</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ProjectRow({ ws, p }: { ws: WorkspaceInfo; p: Project }) {
  const overdue = (p.progress?.overdue ?? 0) > 0 || (p.target_date && p.status !== "completed" && new Date(p.target_date) < new Date());
  return (
    <Card interactive className="group relative grid h-full content-start gap-3 p-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-1 size-3 shrink-0 rounded-sm" style={{ background: p.color }} aria-hidden />
        <div className="min-w-0 flex-1">
          <Link href={`/w/${ws.slug}/projects/${p.slug}`} title={p.name} className="block truncate font-medium after:absolute after:inset-0 hover:underline">{p.name}</Link>
          {p.description && <p className="line-clamp-1 text-sm text-[var(--muted)] [overflow-wrap:anywhere]" title={p.description}>{p.description}</p>}
        </div>
        <Badge className="shrink-0" tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-3 text-sm">
        <OwnerAvatar person={p.owner} showName />
        <MemberStack members={p.members_preview ?? []} total={p.member_count} />
        {overdue && <span className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--danger)]"><AlertCircle className="size-3" /> Overdue</span>}
        {p.target_date && <span className="ml-auto whitespace-nowrap text-xs tabular-nums text-[var(--muted)]">Due {new Date(p.target_date).toLocaleDateString()}</span>}
      </div>
      {p.progress && p.progress.total > 0 && (
        <div className="mt-auto flex items-center gap-2">
          <ProgressBar value={p.progress.percent} label={`${p.name} progress`} />
          <span className="w-10 shrink-0 text-right text-xs tabular-nums text-[var(--muted)]">{p.progress.percent}%</span>
        </div>
      )}
    </Card>
  );
}

export function ProjectList({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const status = searchParams.get("status") ?? "";
  const canCreate = usePermission("project.create");
  const [open, setOpen] = React.useState(false);
  // `?new=1` (from the command palette's "/new project") opens the create dialog.
  const wantsNew = searchParams.get("new") === "1";
  React.useEffect(() => {
    if (!wantsNew || !canCreate) return;
    setOpen(true);
    router.replace(`/w/${ws.slug}/projects${status ? `?status=${status}` : ""}`);
  }, [wantsNew, canCreate, router, ws.slug, status]);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["workspace", ws.id, "projects", { status }],
    queryFn: () => projectsApi.list(ws.id, status || undefined),
  });
  return (
    <>
      <PageHeader title="Projects" icon="folder-kanban" description="Owned work with clear accountability."
        actions={<>
          <label htmlFor="status-filter" className="sr-only">Filter by status</label>
          <NativeSelect id="status-filter" className="w-36" value={status}
            onChange={(e) => router.replace(`/w/${ws.slug}/projects${e.target.value ? `?status=${e.target.value}` : ""}`)}>
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </NativeSelect>
          {canCreate && <Button onClick={() => setOpen(true)}><Plus /> New project</Button>}
        </>} />
      {isLoading ? <LoadingRows rows={5} /> : error ? <ErrorState error={error} retry={refetch} /> : data!.length === 0 ? (
        <KiriEmpty title="No projects yet — Kiri is waiting for your first one" icon="folder-kanban"
          description={canCreate ? "Projects have one owner and a team, so everyone knows who's accountable." : "You'll see projects here once someone adds you."}
          action={canCreate ? <Button onClick={() => setOpen(true)}><Plus /> Create a project</Button> : undefined} />
      ) : (
        <div className="grid auto-rows-fr gap-3 lg:grid-cols-2">{data!.map((p) => <ProjectRow key={p.id} ws={ws} p={p} />)}</div>
      )}
      <NewProjectDialog ws={ws} open={open} onOpenChange={setOpen} />
    </>
  );
}
