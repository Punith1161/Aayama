"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Archive, Trash2 } from "lucide-react";
import { Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, Textarea } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { qk, usePermission, useRequiredWorkspace } from "@/sdk/hooks";
import type { WorkspaceInfo } from "@/sdk/types";

const schema = z.object({
  name: z.string().trim().min(1, "Name is required").max(60),
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Lowercase letters, numbers and hyphens"),
  description: z.string().max(500),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  timezone: z.string().optional(),
  currency: z.string().length(3).or(z.literal("")).optional(),
});
type Form = z.infer<typeof schema>;

export default function GeneralSettings() {
  const ws = useRequiredWorkspace();
  const router = useRouter();
  const qc = useQueryClient();
  const canEdit = usePermission("workspace.update");
  const [confirm, setConfirm] = React.useState("");
  const [deleting, setDeleting] = React.useState(false);
  const form = useForm<Form>({
    resolver: zodResolver(schema),
    values: { name: ws.name, slug: ws.slug, description: ws.description, color: ws.color, timezone: "", currency: "" },
  });
  const save = useMutation({
    mutationFn: (v: Form) => {
      const body: Record<string, unknown> = { name: v.name, description: v.description, color: v.color };
      if (v.slug !== ws.slug) body.slug = v.slug;
      if (v.timezone) body.timezone = v.timezone;
      if (v.currency) body.currency = v.currency.toUpperCase();
      return api.patch<WorkspaceInfo>(`/workspaces/${ws.id}`, body);
    },
    onSuccess: async (w) => {
      await qc.invalidateQueries({ queryKey: qk.me });
      toast.success("Settings saved");
      if (w.slug !== ws.slug) router.replace(`/w/${w.slug}/settings`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't save"),
  });
  const archive = useMutation({
    mutationFn: () => api.post(`/workspaces/${ws.id}/${ws.archived_at ? "unarchive" : "archive"}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.me }),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/workspaces/${ws.id}`, { confirm_name: confirm }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: qk.me }); toast.success("Workspace deleted. You can restore it for 30 days."); router.replace("/today"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete"),
  });
  const err = form.formState.errors;
  return (
    <div className="grid max-w-2xl gap-6">
      <Card className="p-5">
        <form className="grid gap-4" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <fieldset disabled={!canEdit} className="grid gap-4">
            <Field id="ws-name" label="Name" error={err.name?.message}><Input {...form.register("name")} /></Field>
            <Field id="ws-slug" label="URL" hint={`aayama.app/w/${form.watch("slug")} — can be changed once; old links keep working.`} error={err.slug?.message}>
              <Input {...form.register("slug")} />
            </Field>
            <Field id="ws-desc" label="Description" error={err.description?.message}><Textarea {...form.register("description")} rows={2} /></Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field id="ws-color" label="Colour"><Input type="color" className="h-9 p-1" {...form.register("color")} /></Field>
              <Field id="ws-tz" label="Timezone" hint="Blank = your account default"><Input placeholder="Asia/Kolkata" {...form.register("timezone")} /></Field>
              <Field id="ws-cur" label="Currency" hint="Blank = your account default"><Input placeholder="INR" maxLength={3} {...form.register("currency")} /></Field>
            </div>
          </fieldset>
          {canEdit && <div><Button type="submit" loading={save.isPending}>Save changes</Button></div>}
        </form>
      </Card>

      {canEdit && (
        <Card className="grid gap-4 border-[var(--danger)]/40 p-5">
          <h2 className="font-semibold">Danger zone</h2>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><p className="text-sm font-medium">{ws.archived_at ? "Unarchive" : "Archive"} workspace</p><p className="text-sm text-[var(--muted)]">Archived workspaces are hidden and read-only.</p></div>
            <Button variant="secondary" onClick={() => archive.mutate()} loading={archive.isPending}><Archive /> {ws.archived_at ? "Unarchive" : "Archive"}</Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><p className="text-sm font-medium">Delete workspace</p><p className="text-sm text-[var(--muted)]">Recoverable for 30 days.</p></div>
            <Button variant="danger" onClick={() => setDeleting(true)}><Trash2 /> Delete</Button>
          </div>
        </Card>
      )}

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent title="Delete workspace?" description={`Type “${ws.name}” to confirm. You can restore it within 30 days.`}>
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); del.mutate(); }}>
            <label htmlFor="confirm-del" className="sr-only">Workspace name</label>
            <Input id="confirm-del" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoFocus />
            <DialogFooter><Button variant="danger" type="submit" disabled={confirm !== ws.name} loading={del.isPending}>Delete workspace</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
