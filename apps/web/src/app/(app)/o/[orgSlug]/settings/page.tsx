"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { Crown, Trash2 } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogFooter, Field, Input, NativeSelect } from "@aayama/ui";
import { useOrg, orgKey } from "@/components/org/org-context";
import { api } from "@/sdk/api";
import { qk } from "@/sdk/hooks";
import { ErrorState, LoadingRows, PageHeader, KiriEmpty } from "@/sdk/components";
import { canManageOrg, type AuditEntry, type OrgDetail, type OrgMember } from "@/lib/org-types";
import { RESERVED_SLUGS } from "@/lib/slug";
import { errorMessage, useDocumentTitle, useFocusMainHeading } from "@/lib/a11y";

const schema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  slug: z.string().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Lowercase letters, numbers and single hyphens")
    .refine((s) => !RESERVED_SLUGS.has(s), "That address is reserved"),
  logo_url: z.string().url("Enter a full URL starting with https://").or(z.literal("")),
});
type Form = z.infer<typeof schema>;

function GeneralForm() {
  const org = useOrg();
  const router = useRouter();
  const qc = useQueryClient();
  const form = useForm<Form>({ resolver: zodResolver(schema), values: { name: org.name, slug: org.slug, logo_url: org.logo_url ?? "" } });
  const save = useMutation({
    mutationFn: (v: Form) => {
      const body: Record<string, unknown> = { name: v.name, logo_url: v.logo_url || null };
      if (v.slug !== org.slug) body.slug = v.slug;
      return api.patch<OrgDetail>(`/organisations/${org.id}`, body);
    },
    onSuccess: async (o) => {
      await qc.invalidateQueries({ queryKey: qk.me });
      toast.success("Organisation saved");
      if (o.slug !== org.slug) router.replace(`/o/${o.slug}/settings`);
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't save")),
  });
  const err = form.formState.errors;
  const slug = form.watch("slug");
  return (
    <Card>
      <CardHeader><CardTitle>General</CardTitle></CardHeader>
      <CardContent>
        <form className="grid max-w-lg gap-4" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <Field id="org-set-name" label="Name" error={err.name?.message}><Input {...form.register("name")} maxLength={80} /></Field>
          <Field id="org-set-slug" label="Address" error={err.slug?.message}
            hint={slug !== org.slug ? `New address /o/${slug}. Old links keep working and redirect.` : `/o/${org.slug}`}>
            <Input {...form.register("slug")} autoComplete="off" spellCheck={false} />
          </Field>
          <Field id="org-set-logo" label="Logo URL" error={err.logo_url?.message}><Input type="url" {...form.register("logo_url")} placeholder="https://…" /></Field>
          <div><Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>Save changes</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function TransferOwnership() {
  const org = useOrg();
  const qc = useQueryClient();
  const members = useQuery({ queryKey: orgKey(org.id, "members"), queryFn: () => api.get<OrgMember[]>(`/organisations/${org.id}/members`) });
  const candidates = (members.data ?? []).filter((m) => m.role === "admin" || m.role === "member");
  const [to, setTo] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const target = candidates.find((m) => m.user_id === to);
  const transfer = useMutation({
    mutationFn: () => api.put(`/organisations/${org.id}/owner`, { user_id: to }),
    onSuccess: async () => {
      setOpen(false);
      toast.success(`${target?.display_name || target?.email} now owns ${org.name}. You're an admin.`);
      await qc.invalidateQueries({ queryKey: qk.me });
      qc.invalidateQueries({ queryKey: orgKey(org.id) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><Crown className="size-4" aria-hidden /> Transfer ownership</CardTitle></CardHeader>
      <CardContent className="grid max-w-lg gap-3">
        <p className="text-sm text-[var(--muted)]">The new owner gets full control, including deleting the organisation. You become an admin.</p>
        {members.isLoading ? <LoadingRows rows={1} /> : candidates.length === 0 ? <p className="text-sm">Add a member or admin first.</p> : (
          <div className="flex flex-wrap items-end gap-2">
            <Field id="transfer-to" label="New owner">
              <NativeSelect value={to} onChange={(e) => setTo(e.target.value)} className="w-64">
                <option value="">Choose a person…</option>
                {candidates.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name || m.email} ({m.role})</option>)}
              </NativeSelect>
            </Field>
            <Button variant="secondary" disabled={!to} onClick={() => { setTyped(""); setOpen(true); }}>Transfer…</Button>
          </div>
        )}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent title={`Transfer ${org.name}?`} description={`Type the organisation name to make ${target?.display_name || target?.email} the owner.`}>
            <Field id="transfer-confirm" label={`Type "${org.name}"`}><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
              <Button variant="danger" disabled={typed !== org.name} loading={transfer.isPending} onClick={() => transfer.mutate()}>Transfer ownership</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}

function DeleteOrganisation() {
  const org = useOrg();
  const router = useRouter();
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const del = useMutation({
    mutationFn: () => api.del(`/organisations/${org.id}`),
    onSuccess: async () => { toast.success(`${org.name} deleted`); router.replace("/today"); await qc.invalidateQueries({ queryKey: qk.me }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card className="border-[var(--danger)]">
      <CardHeader><CardTitle className="flex items-center gap-2 text-[var(--danger)]"><Trash2 className="size-4" aria-hidden /> Delete organisation</CardTitle></CardHeader>
      <CardContent className="grid max-w-lg gap-3">
        <p className="text-sm text-[var(--muted)]">Deletes the organisation and all of its workspaces. Workspaces can be restored for 30 days from Account → Recently deleted.</p>
        <div><Button variant="danger" onClick={() => { setTyped(""); setOpen(true); }}>Delete organisation…</Button></div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent title={`Delete ${org.name}?`} description="Everyone loses access immediately.">
            <Field id="delete-org-confirm" label={`Type "${org.name}" to confirm`}><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
              <Button variant="danger" disabled={typed !== org.name} loading={del.isPending} onClick={() => del.mutate()}>Delete</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}

function AuditLog() {
  const org = useOrg();
  const audit = useQuery({ queryKey: orgKey(org.id, "audit"), queryFn: () => api.get<AuditEntry[]>(`/organisations/${org.id}/audit`, { query: { limit: 50 } }) });
  return (
    <Card>
      <CardHeader><CardTitle>Audit log</CardTitle><span className="text-xs text-[var(--muted)]">Last 50 events</span></CardHeader>
      <CardContent>
        {audit.isLoading ? <LoadingRows rows={4} /> : audit.error ? <ErrorState error={audit.error} retry={audit.refetch} />
          : (audit.data ?? []).length === 0 ? <p className="text-sm text-[var(--muted)]">Nothing recorded yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <caption className="sr-only">Organisation audit log</caption>
                <thead className="text-left text-xs text-[var(--muted)]"><tr>
                  <th scope="col" className="py-2 pr-3 font-medium">When</th><th scope="col" className="py-2 pr-3 font-medium">Who</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Action</th><th scope="col" className="py-2 font-medium">Details</th></tr></thead>
                <tbody>
                  {audit.data!.map((a) => (
                    <tr key={a.id} className="border-t border-[var(--border)] align-top">
                      <td className="whitespace-nowrap py-2 pr-3 text-[var(--muted)]"><time dateTime={a.created_at}>{format(new Date(a.created_at), "d MMM yyyy, HH:mm")}</time></td>
                      <td className="py-2 pr-3">{a.actor_name ?? "System"}</td>
                      <td className="py-2 pr-3"><code className="text-xs">{a.action}</code></td>
                      <td className="py-2 text-xs text-[var(--muted)]">{a.data && Object.keys(a.data).length ? Object.entries(a.data).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ") : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </CardContent>
    </Card>
  );
}

export default function OrgSettingsPage() {
  const org = useOrg();
  useDocumentTitle(`Settings · ${org.name}`);
  useFocusMainHeading(org.id);
  const admin = canManageOrg(org.role);
  return (
    <div className="grid gap-6">
      <PageHeader title="Organisation settings" icon="settings" />
      {!admin ? (
        <KiriEmpty title="Only owners and admins can change settings" description="Ask an admin if something needs to change." />
      ) : (
        <>
          <GeneralForm />
          {org.role === "owner" && <TransferOwnership />}
          <AuditLog />
          {org.role === "owner" && <DeleteOrganisation />}
        </>
      )}
    </div>
  );
}
