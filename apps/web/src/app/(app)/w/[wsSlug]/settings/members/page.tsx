"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { UserMinus, UserPlus } from "lucide-react";
import { Avatar, Button, Card, NativeSelect } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { ErrorState, LoadingRows, RoleChip } from "@/sdk/components";
import { usePermission, useRequiredWorkspace } from "@/sdk/hooks";

interface Member { user_id: string; email: string; display_name: string; avatar_url: string | null; role: string; implicit: boolean }
interface OrgMember { user_id: string; email: string; display_name: string; role: string }

export default function MembersSettings() {
  const ws = useRequiredWorkspace();
  const qc = useQueryClient();
  const canManage = usePermission("workspace.members.manage");
  const key = ["workspace", ws.id, "members"];
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => api.get<Member[]>(`/workspaces/${ws.id}/members`) });
  const orgMembers = useQuery({
    queryKey: ["org", ws.org_id, "members"],
    queryFn: () => api.get<OrgMember[]>(`/organisations/${ws.org_id}/members`),
    enabled: !!ws.org_id && canManage,
  });
  const [pick, setPick] = React.useState("");
  const [role, setRole] = React.useState("");
  const add = useMutation({
    mutationFn: () => api.post(`/workspaces/${ws.id}/members`, { user_id: pick, role: role || null }),
    onSuccess: () => { setPick(""); qc.invalidateQueries({ queryKey: key }); toast.success("Member added"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/workspaces/${ws.id}/members/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't remove"),
  });
  if (isLoading) return <LoadingRows />;
  if (error) return <ErrorState error={error} />;
  const candidates = (orgMembers.data ?? []).filter((m) => m.role !== "guest" && !data?.some((d) => d.user_id === m.user_id));
  return (
    <div className="grid max-w-3xl gap-4">
      {canManage && (
        <Card className="flex flex-wrap items-end gap-2 p-4">
          <div className="grid flex-1 gap-1">
            <label htmlFor="add-member" className="text-sm font-medium">Add from organisation</label>
            <NativeSelect id="add-member" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose a person…</option>
              {candidates.map((c) => <option key={c.user_id} value={c.user_id}>{c.display_name} ({c.email})</option>)}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <label htmlFor="add-role" className="text-sm font-medium">Role</label>
            <NativeSelect id="add-role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">From organisation role</option>
              <option value="manager">Manager</option><option value="editor">Editor</option><option value="viewer">Viewer</option>
            </NativeSelect>
          </div>
          <Button onClick={() => add.mutate()} disabled={!pick} loading={add.isPending}><UserPlus /> Add</Button>
          <p className="w-full text-xs text-[var(--muted)]">Guests can't join whole workspaces — add them to specific projects instead.</p>
        </Card>
      )}
      <Card>
        <ul className="divide-y divide-[var(--border)]">
          {data!.map((m) => (
            <li key={m.user_id} className="flex items-center gap-3 px-4 py-3">
              <Avatar name={m.display_name || m.email} src={m.avatar_url} size={32} />
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{m.display_name}</p><p className="truncate text-xs text-[var(--muted)]">{m.email}{m.implicit && " · via organisation admin role"}</p></div>
              <RoleChip role={m.role} />
              {canManage && !m.implicit && (
                <Button variant="ghost" size="icon-sm" aria-label={`Remove ${m.display_name}`} onClick={() => remove.mutate(m.user_id)}><UserMinus /></Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
