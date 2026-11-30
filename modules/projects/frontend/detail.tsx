"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, Trash2, UserMinus, UserPlus } from "lucide-react";
import {
  Avatar, Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogFooter, Field, Input,
  NativeSelect, ProgressBar, Textarea, cn,
} from "@aayama/ui";
import {
  ActivityFeed, ApiError, ErrorState, LinkedItemsPanel, LoadingRows, MemberStack, OwnerAvatar, PageHeader, RoleChip,
  api, toast, useEnabledModules, usePermissions, type ModulePageProps, type Project, type WorkspaceInfo,
} from "@aayama/sdk";
import { STATUS_LABEL, STATUS_TONE, projectsApi } from "./api";

function Members({ ws, project, canManage, canTransfer }: { ws: WorkspaceInfo; project: Project; canManage: boolean; canTransfer: boolean }) {
  const qc = useQueryClient();
  const key = ["workspace", ws.id, "projects", project.id, "members"];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => projectsApi.members(ws.id, project.id) });
  const candidatesQ = useQuery({
    queryKey: ["candidates", ws.org_id ?? ws.id],
    queryFn: async () => ws.org_id
      ? (await api.get<{ user_id: string; display_name: string; email: string; role: string }[]>(`/organisations/${ws.org_id}/members`))
      : (await projectsApi.wsMembers(ws.id)).map((m) => ({ user_id: m.user_id, display_name: m.display_name, email: m.email ?? "", role: m.role })),
    enabled: canManage,
  });
  const [pick, setPick] = React.useState("");
  const [role, setRole] = React.useState("contributor");
  const [transferTo, setTransferTo] = React.useState<string | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["workspace", ws.id, "projects"] }); };
  const add = useMutation({
    mutationFn: () => projectsApi.addMember(ws.id, project.id, pick, role),
    onSuccess: () => { setPick(""); refresh(); toast.success("Member added"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add member"),
  });
  const changeRole = useMutation({
    mutationFn: ({ id, r }: { id: string; r: string }) => projectsApi.addMember(ws.id, project.id, id, r),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => projectsApi.removeMember(ws.id, project.id, id),
    onSuccess: refresh,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't remove"),
  });
  const transfer = useMutation({
    mutationFn: (id: string) => projectsApi.transfer(ws.id, project.id, id),
    onSuccess: () => { setTransferTo(null); refresh(); toast.success("Ownership transferred"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't transfer"),
  });
  if (isLoading) return <LoadingRows />;
  const candidates = (candidatesQ.data ?? []).filter((c) => !data?.some((d) => d.user_id === c.user_id));
  const target = data?.find((m) => m.user_id === transferTo);
  return (
    <div className="grid max-w-3xl gap-4">
      {canManage && (
        <Card className="flex flex-wrap items-end gap-2 p-4">
          <div className="grid min-w-0 flex-[1_1_12rem] gap-1">
            <label htmlFor="pm-add" className="text-sm font-medium">Add member</label>
            <NativeSelect id="pm-add" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose a person…</option>
              {candidates.map((c) => <option key={c.user_id} value={c.user_id}>{c.display_name} — {c.role}</option>)}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <label htmlFor="pm-role" className="text-sm font-medium">Role</label>
            <NativeSelect id="pm-role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="lead">Lead</option><option value="contributor">Contributor</option><option value="viewer">Viewer</option>
            </NativeSelect>
          </div>
          <Button onClick={() => add.mutate()} disabled={!pick} loading={add.isPending}><UserPlus /> Add</Button>
        </Card>
      )}
      <Card>
        <ul className="divide-y divide-[var(--border)]">
          {data!.map((m) => (
            <li key={m.user_id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
              <Avatar name={m.display_name || m.email} src={m.avatar_url} size={32} />
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium" title={m.display_name}>{m.display_name}</p><p className="truncate text-xs text-[var(--muted)]" title={m.email}>{m.email}</p></div>
              {m.role === "owner" || !canManage ? <RoleChip role={m.role} /> : (
                <>
                  <label htmlFor={`role-${m.user_id}`} className="sr-only">Role for {m.display_name}</label>
                  <NativeSelect id={`role-${m.user_id}`} className="w-36 shrink-0" value={m.role} onChange={(e) => changeRole.mutate({ id: m.user_id, r: e.target.value })}>
                    <option value="lead">Lead</option><option value="contributor">Contributor</option><option value="viewer">Viewer</option>
                  </NativeSelect>
                </>
              )}
              {canTransfer && m.role !== "owner" && (
                <Button variant="ghost" size="sm" onClick={() => setTransferTo(m.user_id)}><Crown /> Make owner</Button>
              )}
              {canManage && m.role !== "owner" && (
                <Button variant="ghost" size="icon-sm" aria-label={`Remove ${m.display_name}`} onClick={() => remove.mutate(m.user_id)}><UserMinus /></Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <p className="text-xs text-[var(--muted)]">A project always has exactly one owner. To remove the owner, transfer ownership first.</p>
      <Dialog open={!!transferTo} onOpenChange={(o) => !o && setTransferTo(null)}>
        {target && (
          <DialogContent title={`Make ${target.display_name} the owner?`} description="They'll be accountable for this project and can manage members and settings. The current owner becomes a Lead.">
            <DialogFooter>
              <Button variant="secondary" onClick={() => setTransferTo(null)}>Cancel</Button>
              <Button onClick={() => transfer.mutate(target.user_id)} loading={transfer.isPending}><Crown /> Transfer ownership</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function SettingsTab({ ws, project, etag }: { ws: WorkspaceInfo; project: Project; etag: string | null }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [f, setF] = React.useState({
    name: project.name, description: project.description, status: project.status, color: project.color,
    start_date: project.start_date ?? "", target_date: project.target_date ?? "",
  });
  const save = useMutation({
    mutationFn: () => projectsApi.update(ws.id, project.id, { ...f, start_date: f.start_date || null, target_date: f.target_date || null }, etag),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["workspace", ws.id, "projects"] }); toast.success("Project updated"); },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412 ? "Someone else changed this project. Reload to see their changes." : e instanceof ApiError ? e.message : "Couldn't save"),
  });
  const del = useMutation({
    mutationFn: () => projectsApi.remove(ws.id, project.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["workspace", ws.id, "projects"] }); router.push(`/w/${ws.slug}/projects`); },
  });
  return (
    <Card className="max-w-2xl p-5">
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field id="ps-name" label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} required /></Field>
        <Field id="ps-desc" label="Description"><Textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <Field id="ps-status" label="Status">
            <NativeSelect value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as Project["status"] })}>
              {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </NativeSelect>
          </Field>
          <Field id="ps-color" label="Colour"><Input type="color" className="p-1" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></Field>
          <Field id="ps-start" label="Start"><Input type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field id="ps-target" label="Target"><Input type="date" value={f.target_date} onChange={(e) => setF({ ...f, target_date: e.target.value })} /></Field>
        </div>
        <div className="flex justify-between">
          <Button type="submit" loading={save.isPending}>Save</Button>
          <Button type="button" variant="ghost" className="text-[var(--danger)]" onClick={() => confirm(`Delete ${project.name}? This cannot be undone.`) && del.mutate()}><Trash2 /> Delete project</Button>
        </div>
      </form>
    </Card>
  );
}

export function ProjectDetail({ workspace: ws, segments }: ModulePageProps) {
  const router = useRouter();
  const slug = segments[1]!;
  const tab = segments[2] ?? "overview";
  const { data: res, isLoading, error, refetch } = useQuery({
    queryKey: ["workspace", ws.id, "projects", "slug", slug],
    queryFn: () => projectsApi.bySlug(ws.id, slug),
  });
  const project = res?.data;
  React.useEffect(() => {
    if (project?.redirected) router.replace(`/w/${ws.slug}/projects/${project.slug}${segments[2] ? `/${segments[2]}` : ""}`);
  }, [project, router, ws.slug, segments]);
  const { data: perms } = usePermissions(ws.id, project?.id);
  const { data: modules } = useEnabledModules(ws);
  const membersQ = useQuery({
    queryKey: ["workspace", ws.id, "projects", project?.id, "members"],
    queryFn: () => projectsApi.members(ws.id, project!.id),
    enabled: !!project,
  });
  React.useEffect(() => { if (project) document.title = `${project.name} · ${ws.name}`; }, [project, ws.name]);

  if (isLoading) return <LoadingRows rows={6} />;
  if (error || !project) return <ErrorState error={error} retry={refetch} />;
  const can = (c: string) => !!perms?.capabilities.includes(c);
  const moduleTabs = (modules ?? []).flatMap((m) => m.projectTabs ?? []).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  const tabs = [{ key: "overview", label: "Overview" }, ...moduleTabs.map((t) => ({ key: t.key, label: t.label })),
    { key: "members", label: "Members" }, ...(can("project.update") ? [{ key: "settings", label: "Settings" }] : [])];
  const active = moduleTabs.find((t) => t.key === tab);
  const base = `/w/${ws.slug}/projects/${project.slug}`;
  const members = membersQ.data?.map((m) => ({ id: m.user_id, display_name: m.display_name, avatar_url: m.avatar_url })) ?? [];

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-2 flex min-w-0 items-center gap-1 text-sm text-[var(--muted)]"><Link href={`/w/${ws.slug}/projects`} className="shrink-0 hover:underline">Projects</Link><span aria-hidden>/</span><span className="min-w-0 truncate" title={project.name}>{project.name}</span></nav>
      <PageHeader title={project.name} description={project.description || undefined}
        actions={<>
          <Badge className="shrink-0" tone={STATUS_TONE[project.status]}>{STATUS_LABEL[project.status]}</Badge>
          <OwnerAvatar person={project.owner} showName />
          <MemberStack members={members} />
          {project.my_role && <RoleChip role={project.my_role} />}
        </>} />
      <nav aria-label="Project sections" className="mb-6 flex gap-1 overflow-x-auto border-b border-[var(--border)]">
        {tabs.map((t) => (
          <Link key={t.key} href={t.key === "overview" ? base : `${base}/${t.key}`} aria-current={tab === t.key ? "page" : undefined}
            className={cn("-mb-px whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-[var(--muted)] hover:text-[var(--fg)]", tab === t.key && "border-[var(--accent)] text-[var(--fg)]")}>
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === "overview" && (
        <div className="grid items-start gap-4 lg:grid-cols-3">
          <div className="grid min-w-0 gap-4 lg:col-span-2">
            <Card>
              <CardHeader><CardTitle>Progress</CardTitle></CardHeader>
              <CardContent className="grid gap-2 text-sm">
                {project.target_date && <p className="tabular-nums">Target: {new Date(project.target_date).toLocaleDateString()}</p>}
                <ProgressBar value={project.progress?.percent ?? 0} label="Project progress" />
                <p className="text-[var(--muted)]">Progress comes from milestones and tasks when the Tasks module is enabled.</p>
              </CardContent>
            </Card>
            <Card><CardContent className="pt-4"><LinkedItemsPanel workspace={ws} entity={{ type: "project", id: project.id }} canEdit={can("project.read") && !perms?.archived && ws.role !== "viewer"} /></CardContent></Card>
          </div>
          <Card>
            <CardHeader><CardTitle>Activity</CardTitle></CardHeader>
            <CardContent><ActivityFeed workspace={ws} scope={{ project_id: project.id }} /></CardContent>
          </Card>
        </div>
      )}
      {tab === "members" && <Members ws={ws} project={project} canManage={can("project.members.manage")} canTransfer={can("project.transfer")} />}
      {tab === "settings" && can("project.update") && <SettingsTab ws={ws} project={project} etag={res!.etag} />}
      {active && <active.Component workspace={ws} project={project} />}
    </>
  );
}
