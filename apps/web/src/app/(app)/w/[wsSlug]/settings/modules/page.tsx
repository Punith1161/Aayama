"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Trash2 } from "lucide-react";
import { Badge, Button, Card, Dialog, DialogContent, DialogFooter, Input, Switch } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { ErrorState, Icon, LoadingRows } from "@/sdk/components";
import { qk, usePermission, useRequiredWorkspace } from "@/sdk/hooks";
import { SidebarSection } from "./sidebar-section";

interface WsModule {
  key: string; name: string; category: string; description: string; icon: string; version: string; system: boolean;
  requires: string[]; dependents: string[]; status: "enabled" | "disabled"; installed: boolean; update_available: boolean;
}
const CATEGORY_LABEL: Record<string, string> = { work: "Work", money: "Money", life: "Life", collaboration: "Collaboration", system: "System" };

export default function ModulesSettings() {
  const ws = useRequiredWorkspace();
  const qc = useQueryClient();
  const canManage = usePermission("workspace.modules.manage");
  const canRequest = usePermission("workspace.modules.request");
  const key = ["workspace", ws.id, "modules"];
  const { data, isLoading, error, refetch } = useQuery({ queryKey: key, queryFn: () => api.get<WsModule[]>(`/workspaces/${ws.id}/modules`) });
  const [confirmDisable, setConfirmDisable] = React.useState<WsModule | null>(null);
  const [purge, setPurge] = React.useState<WsModule | null>(null);
  const [purgeText, setPurgeText] = React.useState("");

  const toggle = useMutation({
    mutationFn: ({ k, enabled }: { k: string; enabled: boolean }) =>
      api.put<{ changed: string[]; modules: WsModule[] }>(`/workspaces/${ws.id}/modules/${k}`, { enabled }),
    onSuccess: async (res, vars) => {
      qc.setQueryData(key, res.modules);
      await qc.invalidateQueries({ queryKey: qk.me });
      await qc.invalidateQueries({ queryKey: ["workspace", ws.id, "dashboard"] });
      const names = res.changed.map((c) => res.modules.find((m) => m.key === c)?.name ?? c).join(", ");
      // Changes apply immediately, with an undo toast.
      toast.success(`${vars.enabled ? "Enabled" : "Disabled"} ${names}`, {
        action: { label: "Undo", onClick: () => res.changed.slice().reverse().forEach((c) => toggle.mutate({ k: c, enabled: !vars.enabled })) },
      });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't change module"),
  });
  const request = useMutation({
    mutationFn: ({ k, enable }: { k: string; enable: boolean }) => api.post(`/workspaces/${ws.id}/module-requests`, { module_key: k, enable }),
    onSuccess: () => toast.success("Request sent to workspace managers"),
  });
  const doPurge = useMutation({
    mutationFn: (k: string) => api.post(`/workspaces/${ws.id}/modules/${k}/purge`, { confirm: purgeText }),
    onSuccess: () => { toast.success("Module data purged"); setPurge(null); setPurgeText(""); refetch(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't purge"),
  });

  if (isLoading) return <LoadingRows rows={6} />;
  if (error) return <ErrorState error={error} retry={refetch} />;
  const modules = (data ?? []).filter((m) => !m.system);
  const byName = new Map((data ?? []).map((m) => [m.key, m]));
  const groups = [...new Set(modules.map((m) => m.category))];

  const onToggle = (m: WsModule, enabled: boolean) => {
    if (!canManage) return request.mutate({ k: m.key, enable: enabled });
    const enabledDependents = m.dependents.filter((d) => byName.get(d)?.status === "enabled");
    if (!enabled && enabledDependents.length) return setConfirmDisable(m);
    toggle.mutate({ k: m.key, enabled });
  };

  return (
    <div className="grid gap-8">
      <SidebarSection ws={ws} />

      <section aria-labelledby="modules-heading" className="grid gap-6">
      <div>
        <h2 id="modules-heading" className="text-sm font-semibold text-[var(--fg)]">Modules</h2>
        <p className="text-sm text-[var(--muted)]">
          {canManage ? "Turn modules on or off for everyone in this workspace." : "Only workspace managers can turn modules on or off."}
        </p>
      </div>
      {!canManage && canRequest && <p className="rounded-md bg-[var(--accent-soft)] p-3 text-sm">Changes you make here are sent to workspace managers as requests.</p>}
      {groups.map((g) => (
        <section key={g} aria-labelledby={`cat-${g}`}>
          <h3 id={`cat-${g}`} className="mb-2 text-xs font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">{CATEGORY_LABEL[g] ?? g}</h3>
          <div className="grid gap-3 md:grid-cols-2">
            {modules.filter((m) => m.category === g).map((m) => {
              const on = m.status === "enabled";
              const missing = m.requires.filter((r) => byName.get(r)?.status !== "enabled");
              return (
                <Card key={m.key} className="flex items-start gap-3 p-4">
                  <span className="rounded-md bg-[var(--surface-2)] p-2"><Icon name={m.icon} /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-medium" id={`m-${m.key}`}>{m.name}</h4>
                      <Badge tone={on ? "success" : "neutral"}>{on ? "Enabled" : m.installed ? "Disabled (data kept)" : "Off"}</Badge>
                      {m.update_available && <Badge tone="accent">Update</Badge>}
                    </div>
                    <p className="text-sm text-[var(--muted)]">{m.description}</p>
                    {!on && missing.length > 0 && <p className="mt-1 text-xs text-[var(--muted)]">Turning this on also enables {missing.map((r) => byName.get(r)?.name ?? r).join(", ")}.</p>}
                    {on && m.dependents.length > 0 && <p className="mt-1 text-xs text-[var(--muted)]">Needed by {m.dependents.map((d) => byName.get(d)?.name ?? d).join(", ")}.</p>}
                    {!on && m.installed && canManage && (
                      <Button variant="link" size="sm" className="mt-1 h-auto text-[var(--danger)]" onClick={() => setPurge(m)}><Trash2 /> Purge data</Button>
                    )}
                  </div>
                  <Switch checked={on} onCheckedChange={(v) => onToggle(m, v)} aria-labelledby={`m-${m.key}`} disabled={(!canManage && !canRequest) || toggle.isPending} />
                </Card>
              );
            })}
          </div>
        </section>
      ))}
      </section>

      <Dialog open={!!confirmDisable} onOpenChange={(o) => !o && setConfirmDisable(null)}>
        {confirmDisable && (
          <DialogContent title={`Disable ${confirmDisable.name}?`}
            description={`${confirmDisable.dependents.filter((d) => byName.get(d)?.status === "enabled").map((d) => byName.get(d)?.name).join(", ")} will also be disabled. Data is kept and comes back when you re-enable.`}>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setConfirmDisable(null)}>Cancel</Button>
              <Button variant="danger" onClick={() => { toggle.mutate({ k: confirmDisable.key, enabled: false }); setConfirmDisable(null); }}><AlertTriangle /> Disable all</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={!!purge} onOpenChange={(o) => { if (!o) { setPurge(null); setPurgeText(""); } }}>
        {purge && (
          <DialogContent title={`Purge ${purge.name} data?`} description={`This permanently deletes all ${purge.name} data in ${ws.name}. Type “${purge.key}” to confirm.`}>
            <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); doPurge.mutate(purge.key); }}>
              <label htmlFor="purge-confirm" className="sr-only">Module key</label>
              <Input id="purge-confirm" value={purgeText} onChange={(e) => setPurgeText(e.target.value)} autoFocus />
              <DialogFooter><Button variant="danger" type="submit" disabled={purgeText !== purge.key} loading={doPurge.isPending}>Purge permanently</Button></DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
