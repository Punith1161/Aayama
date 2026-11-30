"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RotateCcw, Trash2 } from "lucide-react";
import { Button, Card } from "@aayama/ui";
import { api } from "@/sdk/api";
import { LoadingRows } from "@/sdk/components";
import { useRequiredWorkspace } from "@/sdk/hooks";

interface Preset { id: string; name: string; builtin: boolean }

export default function LayoutSettings() {
  const ws = useRequiredWorkspace();
  const qc = useQueryClient();
  const presetsKey = ["workspace", ws.id, "dashboard", "presets"];
  const { data, isLoading } = useQuery({ queryKey: presetsKey, queryFn: () => api.get<Preset[]>(`/workspaces/${ws.id}/dashboard/presets`) });
  const reset = useMutation({
    mutationFn: () => api.del(`/workspaces/${ws.id}/dashboard/layout`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["workspace", ws.id, "dashboard"] }); toast.success("Dashboard reset to default"); },
  });
  const delPreset = useMutation({
    mutationFn: (id: string) => api.del(`/workspaces/${ws.id}/dashboard/presets/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: presetsKey }),
  });
  return (
    <div className="grid max-w-2xl gap-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div><p className="font-medium">Reset my dashboard</p><p className="text-sm text-[var(--muted)]">Only your view changes. Other people's dashboards are untouched.</p></div>
        <Button variant="secondary" onClick={() => reset.mutate()} loading={reset.isPending}><RotateCcw /> Reset</Button>
      </Card>
      <Card className="p-4">
        <h2 className="mb-2 font-medium">My presets</h2>
        {isLoading ? <LoadingRows rows={2} /> : (data ?? []).filter((p) => !p.builtin).length === 0 ? (
          <p className="text-sm text-[var(--muted)]">Save a preset from the dashboard while editing your layout.</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {data!.filter((p) => !p.builtin).map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2">
                <span className="text-sm">{p.name}</span>
                <Button variant="ghost" size="icon-sm" aria-label={`Delete preset ${p.name}`} onClick={() => delPreset.mutate(p.id)}><Trash2 /></Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
