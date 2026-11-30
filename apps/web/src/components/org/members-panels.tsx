"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Check, KeyRound, LogOut, Plus, RefreshCw, Trash2, UserMinus, X } from "lucide-react";
import {
  Avatar, Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Dialog, DialogContent, DialogFooter,
  Field, Input, NativeSelect, Switch, Textarea,
} from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { qk } from "@/sdk/hooks";
import { ErrorState, LoadingRows, RoleChip } from "@/sdk/components";
import type { OrgRole, OrganisationInfo } from "@/sdk/types";
import { errorMessage } from "@/lib/a11y";
import {
  canManageOrg, joinCodeStatus, type JoinCode, type JoinRequest, type OrgDetail, type OrgInvitation, type OrgMember,
} from "@/lib/org-types";
import { parseEmails } from "@/components/onboarding/wizard-state";
import { OneTimeCode } from "./join-widgets";
import { orgKey } from "./org-context";

type Announce = (m: string) => void;
interface OwnedProject { id: string; name: string; slug: string; workspace_slug: string }

// ------------------------------------------------------------------ members
export function MembersTable({ org, meId, announce }: { org: OrganisationInfo; meId: string; announce: Announce }) {
  const qc = useQueryClient();
  const router = useRouter();
  const admin = canManageOrg(org.role);
  const key = orgKey(org.id, "members");
  const members = useQuery({ queryKey: key, queryFn: () => api.get<OrgMember[]>(`/organisations/${org.id}/members`) });
  const [blocked, setBlocked] = React.useState<{ member: OrgMember; projects: OwnedProject[] } | null>(null);
  const [removing, setRemoving] = React.useState<OrgMember | null>(null);
  const [leaving, setLeaving] = React.useState(false);

  const role = useMutation({
    mutationFn: ({ userId, r }: { userId: string; r: OrgRole }) => api.patch(`/organisations/${org.id}/members/${userId}`, { role: r }),
    onMutate: async ({ userId, r }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<OrgMember[]>(key);
      qc.setQueryData<OrgMember[]>(key, (rows) => rows?.map((m) => (m.user_id === userId ? { ...m, role: r } : m)));
      return { prev };
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(key, ctx.prev); toast.error(errorMessage(e)); },
    onSuccess: (_d, v) => announce(`Role changed to ${v.r}.`),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: (m: OrgMember) => api.del(`/organisations/${org.id}/members/${m.user_id}`),
    onSuccess: (_d, m) => { setRemoving(null); announce(`${m.display_name || m.email} removed.`); toast.success("Member removed"); qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: qk.me }); },
    onError: (e, m) => {
      setRemoving(null);
      const projects = e instanceof ApiError && e.status === 409 ? (e.problem.projects as OwnedProject[] | undefined) : undefined;
      if (projects?.length) setBlocked({ member: m, projects });
      else toast.error(errorMessage(e));
    },
  });
  const leave = useMutation({
    mutationFn: () => api.post(`/organisations/${org.id}/leave`),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: qk.me }); toast.success(`You left ${org.name}`); router.replace("/today"); },
    onError: (e) => {
      setLeaving(false);
      const projects = e instanceof ApiError && e.status === 409 ? (e.problem.projects as OwnedProject[] | undefined) : undefined;
      const me = members.data?.find((m) => m.user_id === meId);
      if (projects?.length && me) setBlocked({ member: me, projects });
      else toast.error(errorMessage(e));
    },
  });

  if (members.isLoading) return <LoadingRows rows={4} />;
  if (members.error) return <ErrorState error={members.error} retry={members.refetch} />;
  const rows = members.data ?? [];

  return (
    <section aria-labelledby="members-h" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="members-h" className="aay-section-title text-sm font-semibold tabular-nums">Members ({rows.length})</h2>
        {org.role !== "owner" && <Button variant="ghost" size="sm" onClick={() => setLeaving(true)}><LogOut /> Leave organisation</Button>}
      </div>
      <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--border)]">
        <table className="w-full min-w-[520px] text-sm">
          <caption className="sr-only">Organisation members and roles</caption>
          <thead className="bg-[var(--surface-2)] text-left text-xs text-[var(--muted)]">
            <tr><th scope="col" className="px-3 py-2 font-medium">Person</th><th scope="col" className="px-3 py-2 font-medium">Role</th>
              <th scope="col" className="px-3 py-2 font-medium">Joined</th>{admin && <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>}</tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const editable = admin && m.role !== "owner" && m.user_id !== meId && !(org.role === "admin" && m.role === "admin");
              const name = m.display_name || m.email;
              return (
                <tr key={m.user_id} className="border-t border-[var(--border)]">
                  <td className="px-3 py-2">
                    <span className="flex min-w-0 max-w-72 items-center gap-2">
                      <Avatar name={name} src={m.avatar_url} size={28} className="shrink-0" />
                      <span className="min-w-0"><span className="block truncate font-medium" title={name}>{name}{m.user_id === meId && " (you)"}</span>
                        <span className="block truncate text-xs text-[var(--muted)]" title={m.email}>{m.email}</span></span>
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {editable ? (
                      <span className="flex items-center gap-2">
                        <RoleChip role={m.role} />
                        <label className="sr-only" htmlFor={`role-${m.user_id}`}>Change role for {name}</label>
                        <NativeSelect id={`role-${m.user_id}`} value={m.role} className="h-8 w-28 text-xs"
                          onChange={(e) => role.mutate({ userId: m.user_id, r: e.target.value as OrgRole })}>
                          {org.role === "owner" && <option value="admin">Admin</option>}
                          <option value="member">Member</option>
                          <option value="guest">Guest</option>
                        </NativeSelect>
                      </span>
                    ) : <RoleChip role={m.role} />}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-[var(--muted)]"><time dateTime={m.joined_at}>{formatDistanceToNow(new Date(m.joined_at), { addSuffix: true })}</time></td>
                  {admin && (
                    <td className="px-3 py-2 text-right">
                      {editable && <Button variant="ghost" size="icon-sm" aria-label={`Remove ${name}`} onClick={() => setRemoving(m)}><UserMinus /></Button>}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent title={`Remove ${removing?.display_name || removing?.email}?`} description="They lose access to this organisation's workspaces and projects. Their work stays.">
          <DialogFooter>
            <Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>Remove</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={leaving} onOpenChange={setLeaving}>
        <DialogContent title={`Leave ${org.name}?`} description="You'll lose access to its workspaces. An admin can invite you back.">
          <DialogFooter>
            <Button variant="secondary" onClick={() => setLeaving(false)}>Cancel</Button>
            <Button variant="danger" loading={leave.isPending} onClick={() => leave.mutate()}>Leave</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!blocked} onOpenChange={(o) => !o && setBlocked(null)}>
        <DialogContent title="Transfer project ownership first"
          description={`${blocked?.member.user_id === meId ? "You own" : `${blocked?.member.display_name || blocked?.member.email} owns`} these projects. Give each one a new owner, then try again.`}>
          <ul className="grid gap-1 text-sm">
            {blocked?.projects.map((p) => (
              <li key={p.id} className="min-w-0 truncate"><Link className="underline" title={p.name} href={`/w/${p.workspace_slug}/projects/${p.slug}`}>{p.name}</Link></li>
            ))}
          </ul>
          <DialogFooter><Button onClick={() => setBlocked(null)}>OK</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

// ------------------------------------------------------------------ join codes
function CreateCodeDialog({ org, workspaces, open, onOpenChange, announce }: {
  org: OrganisationInfo; workspaces: NonNullable<OrgDetail["workspaces"]>; open: boolean; onOpenChange: (o: boolean) => void; announce: Announce;
}) {
  const qc = useQueryClient();
  const [role, setRole] = React.useState<"member" | "admin" | "guest">("member");
  const [wsIds, setWsIds] = React.useState<string[]>([]);
  const [approval, setApproval] = React.useState(false);
  const [maxUses, setMaxUses] = React.useState("");
  const [days, setDays] = React.useState("30");
  const [created, setCreated] = React.useState<string | null>(null);
  React.useEffect(() => { if (open) { setCreated(null); setRole("member"); setWsIds([]); setApproval(false); setMaxUses(""); setDays("30"); } }, [open]);
  const create = useMutation({
    mutationFn: () => api.post<JoinCode>(`/organisations/${org.id}/join-codes`, {
      default_role: role, default_workspace_ids: wsIds, requires_approval: approval,
      max_uses: maxUses ? Number(maxUses) : null, expires_in_days: days ? Number(days) : null,
    }),
    onSuccess: (c) => { setCreated(c.code ?? null); announce("Join code created. Copy it now; it won't be shown again."); qc.invalidateQueries({ queryKey: orgKey(org.id, "join-codes") }); },
  });
  const maxErr = maxUses && !(Number(maxUses) > 0 && Number.isInteger(Number(maxUses))) ? "Whole number above 0" : undefined;
  const daysErr = days && !(Number(days) >= 1 && Number(days) <= 365 && Number.isInteger(Number(days))) ? "1 to 365 days" : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title={created ? "Your new join code" : "Create a join code"} description={created ? undefined : "Anyone with the code can join (or ask to join) with these defaults."}>
        {created ? (
          <>
            <OneTimeCode code={created} orgName={org.name} />
            <DialogFooter><Button onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
          </>
        ) : (
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!maxErr && !daysErr) create.mutate(); }}>
            <Field id="code-role" label="Default role">
              <NativeSelect value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
                <option value="member">Member</option>
                {org.role === "owner" && <option value="admin">Admin</option>}
                <option value="guest">Guest (project access only)</option>
              </NativeSelect>
            </Field>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">Workspaces new members get</legend>
              {workspaces.length === 0 ? <p className="text-sm text-[var(--muted)]">No workspaces in this organisation yet.</p> : workspaces.map((w) => (
                <label key={w.id} className="flex min-w-0 items-center gap-2 text-sm">
                  <Checkbox checked={wsIds.includes(w.id)} onCheckedChange={(c) => setWsIds((ids) => (c ? [...ids, w.id] : ids.filter((x) => x !== w.id)))} />
                  <span className="min-w-0 truncate" title={w.name}>{w.name}</span>
                </label>
              ))}
            </fieldset>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span><span className="font-medium">Require approval</span><span className="block text-xs text-[var(--muted)]">An admin approves each person before they get access.</span></span>
              <Switch checked={approval} onCheckedChange={setApproval} aria-label="Require approval" />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="code-max" label="Max uses" hint="Leave empty for unlimited" error={maxErr}>
                <Input type="number" min={1} inputMode="numeric" value={maxUses} onChange={(e) => setMaxUses(e.target.value)} />
              </Field>
              <Field id="code-days" label="Expires after (days)" hint="Leave empty for no expiry" error={daysErr}>
                <Input type="number" min={1} max={365} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
              </Field>
            </div>
            {create.error && <p role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{errorMessage(create.error)}</p>}
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" loading={create.isPending} disabled={!!maxErr || !!daysErr}>Create code</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function JoinCodesPanel({ org, workspaces, announce }: { org: OrganisationInfo; workspaces: NonNullable<OrgDetail["workspaces"]>; announce: Announce }) {
  const qc = useQueryClient();
  const key = orgKey(org.id, "join-codes");
  const codes = useQuery({ queryKey: key, queryFn: () => api.get<JoinCode[]>(`/organisations/${org.id}/join-codes`) });
  const [creating, setCreating] = React.useState(false);
  const [confirm, setConfirm] = React.useState<{ code: JoinCode; action: "rotate" | "revoke" } | null>(null);
  const [rotated, setRotated] = React.useState<string | null>(null);
  const act = useMutation({
    mutationFn: ({ code, action }: { code: JoinCode; action: "rotate" | "revoke" }) => action === "rotate"
      ? api.post<JoinCode>(`/organisations/${org.id}/join-codes/${code.id}/rotate`)
      : api.del<null>(`/organisations/${org.id}/join-codes/${code.id}`),
    onSuccess: (res, v) => {
      setConfirm(null);
      if (v.action === "rotate" && res && "code" in res && res.code) { setRotated(res.code); announce("Code rotated. Copy the new code now."); }
      else announce("Code revoked.");
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const wsName = (id: string) => workspaces.find((w) => w.id === id)?.name ?? "Workspace";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><KeyRound className="size-4 text-[var(--accent)]" aria-hidden /> Join codes</CardTitle>
        <Button size="sm" onClick={() => setCreating(true)}><Plus /> New code</Button>
      </CardHeader>
      <CardContent className="grid gap-3">
        {rotated && (
          <div className="grid gap-2">
            <OneTimeCode code={rotated} orgName={org.name} />
            <Button variant="ghost" size="sm" className="justify-self-end" onClick={() => setRotated(null)}>I've copied it</Button>
          </div>
        )}
        {codes.isLoading ? <LoadingRows rows={2} /> : codes.error ? <ErrorState error={codes.error} retry={codes.refetch} />
          : (codes.data ?? []).length === 0 ? <p className="text-sm text-[var(--muted)]">No codes yet. Create one to let people join without an email invite.</p> : (
            <ul className="grid gap-2">
              {codes.data!.map((c) => {
                const status = joinCodeStatus(c);
                return (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-[var(--border)] p-3 text-sm">
                    <code className="font-mono tracking-wider">{c.code_hint}</code>
                    <Badge tone={status === "active" ? "success" : "neutral"} className="capitalize">{status}</Badge>
                    <RoleChip role={c.default_role} />
                    <span className="text-xs tabular-nums text-[var(--muted)]">{c.use_count}{c.max_uses ? ` / ${c.max_uses}` : ""} uses</span>
                    <span className="text-xs text-[var(--muted)]">{c.expires_at ? `${new Date(c.expires_at) > new Date() ? "Expires" : "Expired"} ${formatDistanceToNow(new Date(c.expires_at), { addSuffix: true })}` : "No expiry"}</span>
                    {c.requires_approval && <Badge tone="warning">Approval</Badge>}
                    {c.default_workspace_ids.length > 0 && <span className="min-w-0 max-w-full truncate text-xs text-[var(--muted)]" title={c.default_workspace_ids.map(wsName).join(", ")}>→ {c.default_workspace_ids.map(wsName).join(", ")}</span>}
                    {status === "active" && (
                      <span className="ml-auto flex gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setConfirm({ code: c, action: "rotate" })} aria-label={`Rotate code ${c.code_hint}`}><RefreshCw /> Rotate</Button>
                        <Button variant="ghost" size="sm" onClick={() => setConfirm({ code: c, action: "revoke" })} aria-label={`Revoke code ${c.code_hint}`}><Trash2 /> Revoke</Button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
      </CardContent>
      <CreateCodeDialog org={org} workspaces={workspaces} open={creating} onOpenChange={setCreating} announce={announce} />
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent title={confirm?.action === "rotate" ? "Rotate this code?" : "Revoke this code?"}
          description={confirm?.action === "rotate" ? "The old code stops working immediately. You'll see the new code once." : "Nobody can join with it any more. People who already joined keep access."}>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant={confirm?.action === "revoke" ? "danger" : "primary"} loading={act.isPending} onClick={() => confirm && act.mutate(confirm)}>
              {confirm?.action === "rotate" ? "Rotate" : "Revoke"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ------------------------------------------------------------------ join requests
export function JoinRequestsPanel({ org, announce }: { org: OrganisationInfo; announce: Announce }) {
  const qc = useQueryClient();
  const key = orgKey(org.id, "join-requests");
  const reqs = useQuery({ queryKey: key, queryFn: () => api.get<JoinRequest[]>(`/organisations/${org.id}/join-requests`) });
  const decide = useMutation({
    mutationFn: ({ r, approve }: { r: JoinRequest; approve: boolean }) => api.post(`/organisations/${org.id}/join-requests/${r.id}`, { approve }),
    onSuccess: (_d, v) => {
      announce(`${v.r.display_name || v.r.email} ${v.approve ? "approved" : "rejected"}.`);
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: orgKey(org.id, "members") });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card id="requests">
      <CardHeader><CardTitle>Join requests</CardTitle></CardHeader>
      <CardContent>
        {reqs.isLoading ? <LoadingRows rows={2} /> : reqs.error ? <ErrorState error={reqs.error} retry={reqs.refetch} />
          : (reqs.data ?? []).length === 0 ? <p className="text-sm text-[var(--muted)]">No pending requests.</p> : (
            <ul className="grid gap-2">
              {reqs.data!.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-3 text-sm">
                  <Avatar name={r.display_name || r.email} src={r.avatar_url} size={28} className="shrink-0" />
                  <span className="min-w-0 flex-1"><span className="block truncate font-medium" title={r.display_name || r.email}>{r.display_name || r.email}</span>
                    <span className="block truncate text-xs text-[var(--muted)]" title={r.email}>{r.email} · asked {formatDistanceToNow(new Date(r.created_at), { addSuffix: true })}</span></span>
                  {r.default_role && <RoleChip role={r.default_role} />}
                  <Button size="sm" onClick={() => decide.mutate({ r, approve: true })} disabled={decide.isPending}><Check /> Approve</Button>
                  <Button size="sm" variant="secondary" onClick={() => decide.mutate({ r, approve: false })} disabled={decide.isPending}><X /> Reject</Button>
                </li>
              ))}
            </ul>
          )}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ invitations
export function InvitationsPanel({ org, announce }: { org: OrganisationInfo; announce: Announce }) {
  const qc = useQueryClient();
  const key = orgKey(org.id, "invitations");
  const list = useQuery({ queryKey: key, queryFn: () => api.get<OrgInvitation[]>(`/organisations/${org.id}/invitations`) });
  const [text, setText] = React.useState("");
  const [role, setRole] = React.useState<"member" | "admin" | "guest">("member");
  const parsed = parseEmails(text);
  const send = useMutation({
    mutationFn: () => api.post<OrgInvitation[]>(`/organisations/${org.id}/invitations`, { emails: parsed.valid, role }),
    onSuccess: (rows) => { setText(""); announce(`${rows.length} invitation${rows.length === 1 ? "" : "s"} sent.`); toast.success("Invitations sent"); qc.invalidateQueries({ queryKey: key }); },
  });
  const status = (i: OrgInvitation) => i.accepted_at ? "accepted" : i.revoked_at ? "revoked" : new Date(i.expires_at) <= new Date() ? "expired" : "pending";
  return (
    <Card>
      <CardHeader><CardTitle>Invitations</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (parsed.valid.length) send.mutate(); }}>
          <Field id="org-invite-emails" label="Invite by email" hint="Comma or newline separated, up to 50."
            error={parsed.invalid.length ? `Not an email: ${parsed.invalid.slice(0, 3).join(", ")}` : send.error ? errorMessage(send.error) : undefined}>
            <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="priya@company.com" />
          </Field>
          <div className="flex flex-wrap items-end gap-3">
            <Field id="org-invite-role" label="Role">
              <NativeSelect value={role} onChange={(e) => setRole(e.target.value as typeof role)} className="w-36">
                <option value="member">Member</option>
                {org.role === "owner" && <option value="admin">Admin</option>}
                <option value="guest">Guest</option>
              </NativeSelect>
            </Field>
            <Button type="submit" loading={send.isPending} disabled={!parsed.valid.length || parsed.valid.length > 50}>Send invitations</Button>
          </div>
        </form>
        {list.isLoading ? <LoadingRows rows={2} /> : list.error ? <ErrorState error={list.error} retry={list.refetch} />
          : (list.data ?? []).length === 0 ? <p className="text-sm text-[var(--muted)]">No invitations sent yet.</p> : (
            <ul className="grid gap-1 text-sm">
              {list.data!.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] py-2 first:border-0">
                  <span className="min-w-0 flex-1 truncate" title={i.email}>{i.email}</span>
                  <RoleChip role={i.role} />
                  <Badge tone={status(i) === "accepted" ? "success" : status(i) === "pending" ? "accent" : "neutral"} className="capitalize">{status(i)}</Badge>
                  <span className="text-xs text-[var(--muted)]">{formatDistanceToNow(new Date(i.created_at), { addSuffix: true })}</span>
                </li>
              ))}
            </ul>
          )}
      </CardContent>
    </Card>
  );
}
