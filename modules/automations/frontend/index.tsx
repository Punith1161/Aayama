"use client";
import * as React from "react";
import Link from "next/link";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import {
  Badge, Button, Card, Dialog, DialogContent, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  NativeSelect, Switch, Tabs, TabsContent, TabsList, TabsTrigger, type BadgeTone,
} from "@aayama/ui";
import {
  ErrorState, Icon, LoadingRows, PageHeader, KiriEmpty, defineModule, toast, usePermissions,
  type ModulePageProps, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { automationsApi, type Rule, type Run, type RunStatus } from "./api";
import { RuleBuilder } from "./builder";

const TONE: Record<RunStatus, BadgeTone> = { success: "success", failed: "danger", skipped: "warning" };

function StatusBadge({ status }: { status: RunStatus | null }) {
  if (!status) return <Badge>Never ran</Badge>;
  return <Badge tone={TONE[status]}>{status}</Badge>;
}

function ago(iso: string) {
  return formatDistanceToNow(new Date(iso), { addSuffix: true });
}

function RulesTab({ workspace: ws, canManage }: { workspace: WorkspaceInfo; canManage: boolean }) {
  const qc = useQueryClient();
  const key = ["workspace", ws.id, "automations", "rules"] as const;
  const rules = useQuery({ queryKey: key, queryFn: () => automationsApi.rules(ws.id) });
  const catalogue = useQuery({ queryKey: ["workspace", ws.id, "automations", "catalogue"], queryFn: () => automationsApi.catalogue(ws.id) });
  const [editing, setEditing] = React.useState<Rule | "new" | null>(null);

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => automationsApi.update(ws.id, id, { enabled }),
    onMutate: async ({ id, enabled }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Rule[]>(key);
      qc.setQueryData<Rule[]>(key, (old) => old?.map((r) => (r.id === id ? { ...r, enabled } : r)));
      return { prev };
    },
    onError: (_e, _v, c) => { qc.setQueryData(key, c?.prev); toast.error("Couldn't update the rule"); },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => automationsApi.remove(ws.id, id),
    onSuccess: () => { toast.success("Rule deleted"); qc.invalidateQueries({ queryKey: ["workspace", ws.id, "automations"] }); },
    onError: () => toast.error("Couldn't delete the rule"),
  });

  if (rules.isLoading || catalogue.isLoading) return <LoadingRows rows={4} />;
  if (rules.error || catalogue.error) return <ErrorState error={rules.error ?? catalogue.error} retry={() => { rules.refetch(); catalogue.refetch(); }} />;
  const list = rules.data ?? [];
  const actionTitle = (k: string) => catalogue.data?.actions.find((a) => a.key === k)?.title ?? k;

  return (
    <>
      {canManage && list.length > 0 && (
        <div className="mb-3 flex justify-end"><Button onClick={() => setEditing("new")}><Icon name="plus" /> New rule</Button></div>
      )}
      {list.length === 0 ? (
        <KiriEmpty icon="workflow" title="No rules yet"
          description={canManage ? "Rules react to things that happen — e.g. notify you when a high-priority task is completed." : "A workspace manager can create rules here."}
          action={canManage ? <Button onClick={() => setEditing("new")}><Icon name="plus" /> Create your first rule</Button> : undefined} />
      ) : (
        <Card>
          <ul className="divide-y divide-[var(--border)]">
            {list.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <Switch checked={r.enabled} disabled={!canManage} aria-label={`${r.enabled ? "Disable" : "Enable"} ${r.name}`}
                  onCheckedChange={(enabled) => toggle.mutate({ id: r.id, enabled })} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={r.name}>{r.name}</p>
                  <p className="truncate text-xs text-[var(--muted)]" title={`When ${r.trigger_type} → ${actionTitle(r.action_key)}`}>When <code>{r.trigger_type}</code> → {actionTitle(r.action_key)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-[var(--muted)]">
                  <StatusBadge status={r.last_run_status} />
                  {r.last_run_at && <time dateTime={r.last_run_at} title={r.last_run_error ?? undefined}>{ago(r.last_run_at)}</time>}
                </div>
                {canManage && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`}>⋯</Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setEditing(r)}>Edit</DropdownMenuItem>
                      <DropdownMenuItem danger onSelect={() => { if (window.confirm(`Delete “${r.name}”? Its run history goes too.`)) remove.mutate(r.id); }}>Delete</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        {editing !== null && catalogue.data && (
          <DialogContent wide title={editing === "new" ? "New rule" : "Edit rule"} description="When an event happens and the conditions hold, run an action.">
            <RuleBuilder workspace={ws} catalogue={catalogue.data} rule={editing === "new" ? undefined : editing} onDone={() => setEditing(null)} />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function RunRow({ run }: { run: Run }) {
  const [open, setOpen] = React.useState(false);
  return (
    <li className="px-4 py-3">
      <button type="button" className="flex w-full items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] rounded" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="shrink-0"><StatusBadge status={run.status} /></span>
        <span className="min-w-0 flex-1 truncate text-sm" title={`${run.rule_name} on ${run.event_type}`}><span className="font-medium">{run.rule_name}</span> <span className="text-[var(--muted)]">on {run.event_type}</span></span>
        <time className="shrink-0 whitespace-nowrap text-xs text-[var(--muted)]" dateTime={run.ran_at}>{ago(run.ran_at)}</time>
      </button>
      {open && (
        <div className="mt-2 grid gap-1 text-xs">
          {run.error && <p className="text-[var(--danger)] [overflow-wrap:anywhere]">{run.error}</p>}
          <pre className="overflow-x-auto rounded bg-[var(--surface-2)] p-2">{JSON.stringify(run.result, null, 2)}</pre>
          <p className="truncate text-[var(--muted)]" title={run.event_id}>Event {run.event_id}</p>
        </div>
      )}
    </li>
  );
}

function RunsTab({ workspace: ws }: { workspace: WorkspaceInfo }) {
  const [status, setStatus] = React.useState("");
  const [ruleId, setRuleId] = React.useState("");
  const rules = useQuery({ queryKey: ["workspace", ws.id, "automations", "rules"], queryFn: () => automationsApi.rules(ws.id) });
  const q = useInfiniteQuery({
    queryKey: ["workspace", ws.id, "automations", "runs", { status, ruleId }],
    queryFn: ({ pageParam }) => automationsApi.runs(ws.id, { cursor: pageParam, status: status || undefined, rule_id: ruleId || undefined, limit: 30 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <NativeSelect aria-label="Filter by status" className="w-auto max-w-full" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option><option value="success">Success</option><option value="failed">Failed</option><option value="skipped">Skipped</option>
        </NativeSelect>
        <NativeSelect aria-label="Filter by rule" className="w-auto max-w-full sm:max-w-xs" value={ruleId} onChange={(e) => setRuleId(e.target.value)}>
          <option value="">All rules</option>
          {(rules.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </NativeSelect>
      </div>
      {q.isLoading ? <LoadingRows rows={6} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : items.length === 0 ? (
        <KiriEmpty icon="workflow" title="No runs yet" description={status || ruleId ? "Nothing matches these filters." : "Runs appear here when a rule's trigger event happens."} />
      ) : (
        <Card>
          <ul className="divide-y divide-[var(--border)]">{items.map((r) => <RunRow key={r.id} run={r} />)}</ul>
          {q.hasNextPage && (
            <div className="border-t border-[var(--border)] p-3 text-center">
              <Button variant="ghost" size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}

function AutomationsPage({ workspace: ws }: ModulePageProps) {
  const perms = usePermissions(ws.id);
  const caps = perms.data?.capabilities ?? [];
  const canManage = caps.includes("automation.manage");
  return (
    <>
      <PageHeader title="Automations" icon="workflow" description="When something happens, if conditions hold, then do something — no code." />
      {perms.isLoading ? <LoadingRows rows={4} /> : perms.error ? <ErrorState error={perms.error} retry={perms.refetch} /> : !caps.includes("automation.read") ? (
        <KiriEmpty title="No access" description="You don't have permission to see automations in this workspace." />
      ) : (
        <Tabs defaultValue="rules">
          <TabsList className="mb-4 flex border-b border-[var(--border)]">
            <TabsTrigger value="rules">Rules</TabsTrigger>
            <TabsTrigger value="runs">Run log</TabsTrigger>
          </TabsList>
          <TabsContent value="rules"><RulesTab workspace={ws} canManage={canManage} /></TabsContent>
          <TabsContent value="runs"><RunsTab workspace={ws} /></TabsContent>
        </Tabs>
      )}
    </>
  );
}

function RecentRunsWidget({ workspace: ws, size }: WidgetProps) {
  const limit = Math.max(3, size.h * 2);
  const q = useQuery({
    queryKey: ["workspace", ws.id, "automations", "runs", { widget: limit }],
    queryFn: () => automationsApi.runs(ws.id, { limit }),
  });
  if (q.isLoading) return <LoadingRows rows={3} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const items = q.data?.items ?? [];
  if (!items.length) {
    return <p className="text-sm text-[var(--muted)]">No automation runs yet. <Link className="underline" href={`/w/${ws.slug}/automations`}>Set up a rule</Link></p>;
  }
  return (
    <ul className="grid gap-2">
      {items.map((r) => (
        <li key={r.id} className="flex items-center gap-2 text-sm">
          <span className="shrink-0"><StatusBadge status={r.status} /></span>
          <span className="min-w-0 flex-1 truncate" title={r.rule_name}>{r.rule_name}</span>
          <time className="shrink-0 whitespace-nowrap text-xs text-[var(--muted)]" dateTime={r.ran_at}>{ago(r.ran_at)}</time>
        </li>
      ))}
    </ul>
  );
}

export default defineModule({
  key: "automations",
  pages: { automations: AutomationsPage },
  widgets: { "automations.recent_runs": RecentRunsWidget },
});
