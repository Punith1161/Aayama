"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LayoutGrid, Lock, Plus, RotateCcw } from "lucide-react";
import { Button, Dialog, DialogContent, DialogFooter, Skeleton, cn } from "@aayama/ui";
import { toast } from "sonner";
import { ApiError, api, request } from "@/sdk/api";
import { ErrorState, LoadingRows } from "@/sdk/components";
import { usePermissions } from "@/sdk/hooks";
import { useUi } from "@/sdk/ui-store";
import type { FrontendModule, WidgetSpec, WorkspaceInfo } from "@/sdk/types";
import { MODULE_MANIFESTS } from "@/generated/modules";
import { useEnabledFrontendModules } from "@/lib/modules";
import { LiveRegion, errorMessage, useAnnouncer } from "@/lib/a11y";
import { DashboardGrid, type GridWidget } from "./grid";
import { addWidget, applyGrid, forSave, gridChanged, removeWidget, sameLayout, visibleIds, type DashLayout, type GridItem } from "./layout";
import { createLatestQueue } from "./save-queue";

export type { DashLayout, GridItem } from "./layout";

interface LayoutResponse { schema_version: number; revision: number; layout: DashLayout; is_default: boolean; migrated_from: number | null }
interface Preset { id: string; name: string; builtin: boolean; layout: DashLayout }
type Spec = WidgetSpec & { module: string; icon: string };
type WidgetComponent = NonNullable<FrontendModule["widgets"]>[string];

const SAVE_DELAY = 600;

/** Copy for the server's built-in presets, shown as one-click templates. */
const TEMPLATE_COPY: Record<string, { name: string; description: string }> = {
  overview: { name: "Overview", description: "Every widget from your modules in a tidy grid." },
  focus: { name: "Focus", description: "A few large work widgets and nothing else." },
  "money-heavy": { name: "Money first", description: "Money widgets at the top, everything else below." },
  blank: { name: "Blank", description: "Start empty and add only what you need." },
};

function useWidgetCatalogue(ws: WorkspaceInfo) {
  const { data: modules } = useEnabledFrontendModules(ws);
  return React.useMemo(() => {
    const specs = new Map<string, Spec>();
    for (const m of MODULE_MANIFESTS) if (ws.modules.includes(m.key)) for (const w of m.widgets) specs.set(w.id, { ...w, module: m.key, icon: m.icon });
    const components = new Map<string, WidgetComponent>();
    for (const m of modules ?? []) for (const [id, C] of Object.entries(m.widgets ?? {})) components.set(id, C);
    return { specs, components };
  }, [modules, ws.modules]);
}

/**
 * Autosave: the screen updates at once (optimistic cache write); drags are coalesced into one PUT
 * after SAVE_DELAY, writes run one at a time with the latest revision, and anything pending is
 * flushed when the page is hidden or the dashboard unmounts. A 412 (changed in another tab)
 * reloads the server copy; other failures keep the change on screen and offer a retry.
 */
function useLayoutAutosave(wsId: string, key: readonly unknown[]) {
  const qc = useQueryClient();
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = React.useRef<DashLayout | null>(null);

  const [queue] = React.useState(() => createLatestQueue<DashLayout>(
    async (layout) => {
      const current = qc.getQueryData<LayoutResponse>(key);
      const r = await request<LayoutResponse>("PUT", `/workspaces/${wsId}/dashboard/layout`,
        { body: layout, etag: `"layout-${current?.revision ?? 0}"` });
      qc.setQueryData<LayoutResponse>(key, (old) => {
        // A newer edit may already be on screen: keep it, take only the new revision.
        const newer = pending.current || (old && !sameLayout(old.layout, layout));
        return newer && old ? { ...old, revision: r.data.revision, is_default: false } : r.data;
      });
    },
    (error, layout) => {
      if (error instanceof ApiError && error.status === 412) {
        clearTimeout(timer.current);
        pending.current = null;
        queue.clear();
        toast.error("Your dashboard was changed in another tab. Showing the latest version.");
        void qc.invalidateQueries({ queryKey: key });
        return;
      }
      toast.error(`Couldn't save your dashboard. ${errorMessage(error)}`, {
        action: { label: "Retry", onClick: () => void queue.push(qc.getQueryData<LayoutResponse>(key)?.layout ?? layout) },
      });
    },
  ));

  const flush = React.useCallback(() => {
    clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (next) void queue.push(next);
  }, [queue]);

  const persist = React.useCallback((next: DashLayout, immediate = false) => {
    void qc.cancelQueries({ queryKey: key });
    qc.setQueryData<LayoutResponse>(key, (old) => old && { ...old, layout: next });
    pending.current = next;
    clearTimeout(timer.current);
    if (immediate) flush();
    else timer.current = setTimeout(flush, SAVE_DELAY);
  }, [qc, key, flush]);

  /** Abandon unsaved edits and wait for in-flight writes (before a reset). */
  const discard = React.useCallback(async () => {
    clearTimeout(timer.current);
    pending.current = null;
    queue.clear();
    await queue.settled();
  }, [queue]);

  React.useEffect(() => {
    const onPageHide = () => flush();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      flush();
      if (queue.busy) e.preventDefault();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      flush();
    };
  }, [flush, queue]);

  return { persist, flush, discard };
}

/** A module's widget, or a lock when the person's role lacks a capability it needs. */
function ModuleWidget({ ws, spec, Component, size }: { ws: WorkspaceInfo; spec: WidgetSpec; Component?: WidgetComponent; size: { w: number; h: number } }) {
  const { data: perms } = usePermissions(ws.id);
  const allowed = spec.capabilities_required.every((c) => perms?.capabilities.includes(c));
  if (perms && !allowed) {
    return <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-sm text-[var(--muted)]"><Lock className="size-5" aria-hidden /> Not available with your role</div>;
  }
  return Component ? <Component workspace={ws} widgetId={spec.id} size={size} /> : <LoadingRows rows={2} />;
}

function AddWidgetDialog({ ws, open, onOpenChange, specs, shown, onAdd, onTemplate }: {
  ws: WorkspaceInfo; open: boolean; onOpenChange: (open: boolean) => void; specs: Spec[]; shown: Set<string>;
  onAdd: (spec: Spec) => void; onTemplate: (preset: Preset) => void;
}) {
  const presets = useQuery({
    queryKey: ["workspace", ws.id, "dashboard", "presets"],
    queryFn: () => api.get<Preset[]>(`/workspaces/${ws.id}/dashboard/presets`),
    enabled: open,
  });
  const templates = (presets.data ?? []).filter((p) => p.builtin);
  const card = "w-full rounded-[var(--radius-lg)] border border-[var(--border)] p-3 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] motion-reduce:transition-none";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Add to your dashboard" description="Pick a template to rearrange everything at once, or add single widgets.">
        <section aria-labelledby="dash-templates" className="grid gap-2">
          <h3 id="dash-templates" className="text-xs font-semibold text-[var(--muted)]">Templates</h3>
          {presets.isLoading ? (
            <div className="grid gap-2 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>
          ) : presets.error ? (
            <p className="text-sm text-[var(--muted)]">{errorMessage(presets.error)} <button type="button" className="underline" onClick={() => presets.refetch()}>Try again</button></p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {templates.map((p) => (
                <li key={p.id}>
                  <button type="button" className={card} onClick={() => onTemplate(p)}>
                    <span className="block text-sm font-semibold">{TEMPLATE_COPY[p.id]?.name ?? p.name}</span>
                    <span className="mt-0.5 block text-xs text-[var(--muted)]">{TEMPLATE_COPY[p.id]?.description ?? `${p.layout.items.length} widgets`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="dash-widgets" className="grid gap-2">
          <h3 id="dash-widgets" className="text-xs font-semibold text-[var(--muted)]">Widgets</h3>
          {specs.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">Your enabled modules don&apos;t offer any widgets yet. Turn on more modules in workspace settings.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {specs.map((s) => (
                <li key={s.id}>
                  <button type="button" className={cn(card, "flex items-start gap-3")} onClick={() => onAdd(s)}>
                    <Plus className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">
                        {s.title}{shown.has(s.id) && <span className="text-xs font-normal text-[var(--muted)]"> · already on the dashboard</span>}
                      </span>
                      <span className="block text-xs text-[var(--muted)]">{s.description}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

export function Dashboard({ workspace: ws }: { workspace: WorkspaceInfo }) {
  const qc = useQueryClient();
  const key = React.useMemo(() => ["workspace", ws.id, "dashboard", "layout"] as const, [ws.id]);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await request<LayoutResponse>("GET", `/workspaces/${ws.id}/dashboard/layout`)).data,
    // Our own edits are the freshest copy; other tabs are caught by the revision check (412).
    staleTime: Infinity,
  });
  const { specs, components } = useWidgetCatalogue(ws);
  const { persist, flush, discard } = useLayoutAutosave(ws.id, key);
  const [editing, setEditing] = React.useState(false);
  const [gallery, setGallery] = React.useState(false);
  const [confirmReset, setConfirmReset] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  const [msg, announce] = useAnnouncer();

  // The command palette's /customize asks the dashboard to open customize mode once it has loaded.
  const customizeRequested = useUi((s) => s.customizeRequested);
  const ready = !!query.data;
  React.useEffect(() => {
    if (!customizeRequested || !ready) return;
    useUi.getState().setCustomizeRequested(false);
    setEditing(true);
    announce("Customizing your dashboard.");
  }, [customizeRequested, ready, announce]);

  const migratedFrom = query.data?.migrated_from;
  React.useEffect(() => { if (migratedFrom) toast.info("Your dashboard layout was upgraded to the latest format."); }, [migratedFrom]);

  const layout = query.data?.layout;
  const visible = React.useMemo(() => (layout ? visibleIds(layout, (id) => specs.has(id)) : []), [layout, specs]);
  const remove = React.useCallback((id: string) => {
    const current = qc.getQueryData<LayoutResponse>(key)?.layout;
    if (!current) return;
    persist(removeWidget(current, id), true);
    announce(`${specs.get(id)?.title ?? "Widget"} removed. Add it back any time from Add widget.`);
  }, [qc, key, persist, announce, specs]);

  const widgets: GridWidget[] = React.useMemo(() => {
    if (!layout) return [];
    const byId = new Map(layout.items.map((i) => [i.i, i]));
    return visible.map((id) => {
      const item = byId.get(id)!;
      const spec = specs.get(id)!;
      return {
        item, title: spec.title, icon: spec.icon, min: spec.min_size, max: spec.max_size,
        body: <ModuleWidget ws={ws} spec={spec} Component={components.get(id)} size={{ w: item.w, h: item.h }} />,
      };
    });
  }, [layout, visible, specs, components, ws]);

  if (query.error && !query.data) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  if (!query.data || !layout) {
    return (
      <div className="grid gap-4 md:grid-cols-2" aria-busy="true" aria-label="Loading dashboard">
        <Skeleton className="h-28 md:col-span-2" />
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  const isDefault = query.data.is_default;
  const shown = new Set(visible);

  const add = (spec: Spec) => {
    persist(addWidget(layout, spec, visible), true);
    setGallery(false);
    announce(`${spec.title} added to the bottom of your dashboard.`);
    toast.success(`${spec.title} added`);
  };
  const applyTemplate = (p: Preset) => {
    const before = layout;
    persist(forSave(p.layout), true);
    setGallery(false);
    const name = TEMPLATE_COPY[p.id]?.name ?? p.name;
    announce(`${name} template applied.`);
    toast.success(`Applied the ${name} template`, { action: { label: "Undo", onClick: () => persist(before, true) } });
  };
  const onLayoutChange = (grid: readonly GridItem[]) => {
    if (gridChanged(layout.items, grid)) persist(applyGrid(layout, grid));
  };
  const done = () => { flush(); setEditing(false); setGallery(false); announce("Customizing finished. Your dashboard is saved."); };
  const reset = async () => {
    setResetting(true);
    try {
      await discard();
      await api.del(`/workspaces/${ws.id}/dashboard/layout`);
      await qc.invalidateQueries({ queryKey: key });
      setConfirmReset(false);
      announce("Dashboard reset to the default layout.");
      toast.success("Dashboard reset");
    } catch (e) {
      toast.error(`Couldn't reset your dashboard. ${errorMessage(e)}`);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div>
      <LiveRegion message={msg} />
      <div className="mb-4 flex flex-wrap items-center justify-end gap-2">
        {editing ? (
          <>
            <p className="mr-auto text-xs text-[var(--muted)]">Drag widgets by their title, resize from the corner. Changes save automatically.</p>
            <Button size="sm" variant="secondary" onClick={() => setGallery(true)}><Plus /> Add widget</Button>
            {!isDefault && <Button size="sm" variant="ghost" onClick={() => setConfirmReset(true)}><RotateCcw /> Reset</Button>}
            <Button size="sm" onClick={done}><Check /> Done</Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => { setEditing(true); announce("Customizing your dashboard."); }}><LayoutGrid /> Customize</Button>
        )}
      </div>

      {widgets.length === 0 ? (
        <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border)] p-10 text-center">
          <p className="text-sm text-[var(--muted)]">This dashboard is empty.</p>
          <Button className="mt-3" size="sm" onClick={() => { setEditing(true); setGallery(true); }}><Plus /> Add widgets</Button>
        </div>
      ) : (
        <DashboardGrid widgets={widgets} editing={editing} onLayoutChange={onLayoutChange} onRemove={remove} />
      )}

      <AddWidgetDialog ws={ws} open={gallery} onOpenChange={setGallery} specs={[...specs.values()]} shown={shown}
        onAdd={add} onTemplate={applyTemplate} />

      <Dialog open={confirmReset} onOpenChange={(o) => !resetting && setConfirmReset(o)}>
        <DialogContent title="Reset your dashboard?" description="It goes back to the default arrangement for this workspace. Only your own view changes.">
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmReset(false)} disabled={resetting}>Cancel</Button>
            <Button onClick={() => void reset()} loading={resetting}>Reset</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
