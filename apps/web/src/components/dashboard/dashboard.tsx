"use client";
import * as React from "react";
import { Responsive, WidthProvider, type Layout } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useReducedMotion } from "framer-motion";
import { ArrowDown, ArrowUp, Check, LayoutGrid, Lock, Plus, RotateCcw, X } from "lucide-react";
import { Button, Card, Dialog, DialogContent, DialogFooter, Skeleton, cn } from "@aayama/ui";
import { toast } from "sonner";
import { ApiError, api, request } from "@/sdk/api";
import { ErrorState, LoadingRows, KiriEmpty } from "@/sdk/components";
import { usePermissions } from "@/sdk/hooks";
import type { FrontendModule, WidgetSpec, WorkspaceInfo } from "@/sdk/types";
import { MODULE_MANIFESTS } from "@/generated/modules";
import { useEnabledFrontendModules } from "@/lib/modules";
import { LiveRegion, errorMessage, useAnnouncer } from "@/lib/a11y";
import {
  DESKTOP_COLS, TABLET_COLS, addWidget, applyGrid, deriveMd, moveInStack, phoneOrder, removeWidget, sameLayout, visibleIds,
  type DashLayout,
} from "./layout";
import { createLatestQueue } from "./save-queue";

export type { DashLayout, GridItem } from "./layout";

const Grid = WidthProvider(Responsive);

interface LayoutResponse { schema_version: number; revision: number; layout: DashLayout; is_default: boolean; migrated_from: number | null }
interface Preset { id: string; name: string; builtin: boolean; layout: DashLayout }
type Spec = WidgetSpec & { module: string };
type WidgetComponent = NonNullable<FrontendModule["widgets"]>[string];

const ROW_HEIGHT = 56;
const MARGIN = 16;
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
    for (const m of MODULE_MANIFESTS) if (ws.modules.includes(m.key)) for (const w of m.widgets) specs.set(w.id, { ...w, module: m.key });
    const components = new Map<string, WidgetComponent>();
    for (const m of modules ?? []) for (const [id, C] of Object.entries(m.widgets ?? {})) components.set(id, C);
    return { specs, components };
  }, [modules, ws.modules]);
}

function useBreakpoint() {
  const [bp, setBp] = React.useState<"lg" | "md" | "sm" | null>(null);
  React.useEffect(() => {
    const lg = window.matchMedia("(min-width: 1024px)");
    const md = window.matchMedia("(min-width: 640px)");
    const update = () => setBp(lg.matches ? "lg" : md.matches ? "md" : "sm");
    update();
    lg.addEventListener("change", update);
    md.addEventListener("change", update);
    return () => { lg.removeEventListener("change", update); md.removeEventListener("change", update); };
  }, []);
  return bp;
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

function WidgetFrame({ ws, spec, Component, editing, size, onRemove, controls }: {
  ws: WorkspaceInfo; spec: WidgetSpec; Component?: WidgetComponent; editing: boolean;
  size: { w: number; h: number }; onRemove: () => void; controls?: React.ReactNode;
}) {
  const { data: perms } = usePermissions(ws.id);
  const allowed = spec.capabilities_required.every((c) => perms?.capabilities.includes(c));
  return (
    <Card className={cn("flex h-full flex-col overflow-hidden", editing && "ring-2 ring-[var(--accent)]/30")} role="region" aria-label={spec.title}>
      <div className={cn("flex items-center gap-1 border-b border-[var(--border)] px-3 py-2", editing && "drag-handle cursor-grab select-none active:cursor-grabbing")}>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{spec.title}</h2>
        {editing && controls}
        {editing && (
          <Button variant="ghost" size="icon-sm" className="no-drag" onClick={onRemove} aria-label={`Remove ${spec.title}`} title="Remove">
            <X />
          </Button>
        )}
      </div>
      <div className={cn("min-h-0 flex-1 overflow-auto p-3", editing && "pointer-events-none select-none opacity-80")} aria-hidden={editing || undefined}>
        {perms && !allowed ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-sm text-[var(--muted)]"><Lock className="size-5" aria-hidden /> Not available with your role</div>
        ) : Component ? <Component workspace={ws} widgetId={spec.id} size={size} /> : <LoadingRows rows={2} />}
      </div>
    </Card>
  );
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
  const card = "rounded-[var(--radius-lg)] border border-[var(--border)] p-3 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-default disabled:opacity-60 disabled:hover:border-[var(--border)] disabled:hover:bg-transparent";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Add to your dashboard" description="Pick a template to rearrange everything at once, or add single widgets.">
        <section aria-labelledby="dash-templates" className="grid gap-2">
          <h3 id="dash-templates" className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Templates</h3>
          {presets.isLoading ? (
            <div className="grid gap-2 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>
          ) : presets.error ? (
            <p className="text-sm text-[var(--muted)]">{errorMessage(presets.error)} <button type="button" className="underline" onClick={() => presets.refetch()}>Try again</button></p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {templates.map((p) => (
                <li key={p.id}>
                  <button type="button" className={cn(card, "w-full")} onClick={() => onTemplate(p)}>
                    <span className="block text-sm font-semibold">{TEMPLATE_COPY[p.id]?.name ?? p.name}</span>
                    <span className="block text-xs text-[var(--muted)]">{TEMPLATE_COPY[p.id]?.description ?? `${p.layout.items.length} widgets`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="dash-widgets" className="grid gap-2">
          <h3 id="dash-widgets" className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Widgets</h3>
          {specs.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">Your enabled modules don't offer any widgets yet. Turn on more modules in workspace settings.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {specs.map((s) => {
                const on = shown.has(s.id);
                return (
                  <li key={s.id}>
                    <button type="button" className={cn(card, "flex w-full items-start gap-2")} disabled={on} onClick={() => onAdd(s)}
                      aria-label={on ? `${s.title} (already on your dashboard)` : `Add ${s.title}`}>
                      {on ? <Check className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden /> : <Plus className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" aria-hidden />}
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{s.title}{on && <span className="font-normal text-[var(--muted)]"> · on your dashboard</span>}</span>
                        <span className="block text-xs text-[var(--muted)]">{s.description}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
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
  const bp = useBreakpoint();
  const reduced = useReducedMotion();

  const migratedFrom = query.data?.migrated_from;
  React.useEffect(() => { if (migratedFrom) toast.info("Your dashboard layout was upgraded to the latest format."); }, [migratedFrom]);

  if (query.error && !query.data) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  if (!query.data || !bp) {
    return (
      <div className="grid gap-4 md:grid-cols-2" aria-busy="true" aria-label="Loading dashboard">
        <Skeleton className="h-28 md:col-span-2" />
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  const { layout, is_default: isDefault } = query.data;
  const visible = visibleIds(layout, (id) => specs.has(id));
  const shown = new Set(visible);
  const byId = new Map(layout.items.map((i) => [i.i, i]));
  const order = phoneOrder(layout, visible);

  // A saved tablet arrangement may predate a widget; derive positions for any it doesn't mention.
  const savedMd = (layout.md ?? []).filter((i) => shown.has(i.i));
  const tabletItems = [...savedMd, ...deriveMd(layout.items).filter((i) => shown.has(i.i) && !savedMd.some((m) => m.i === i.i))];
  const gridLayouts = {
    lg: visible.map((id) => {
      const it = byId.get(id)!; const s = specs.get(id)!;
      return { ...it, minW: s.min_size[0], minH: s.min_size[1], maxW: s.max_size[0], maxH: s.max_size[1] };
    }),
    md: tabletItems.map((it) => {
      const s = specs.get(it.i)!;
      return { ...it, minW: Math.min(TABLET_COLS, s.min_size[0]), minH: s.min_size[1], maxW: TABLET_COLS, maxH: s.max_size[1] };
    }),
  };

  const add = (spec: Spec) => {
    persist(addWidget(layout, spec), true);
    setGallery(false);
    announce(`${spec.title} added to the bottom of your dashboard.`);
    toast.success(`${spec.title} added`);
  };
  const remove = (spec: WidgetSpec) => {
    persist(removeWidget(layout, spec.id), true);
    announce(`${spec.title} removed. Add it back any time from Add widget.`);
  };
  const applyTemplate = (p: Preset) => {
    const before = layout;
    persist(p.layout, true);
    setGallery(false);
    const name = TEMPLATE_COPY[p.id]?.name ?? p.name;
    announce(`${name} template applied.`);
    toast.success(`Applied the ${name} template`, { action: { label: "Undo", onClick: () => persist(before, true) } });
  };
  const move = (spec: WidgetSpec, dir: -1 | 1) => {
    persist(moveInStack(layout, order, spec.id, dir), true);
    const at = order.indexOf(spec.id) + dir + 1;
    announce(`${spec.title} moved to position ${at} of ${order.length}.`);
  };
  const onLayoutChange = (current: Layout[]) => {
    if (!editing || bp === "sm") return;
    const before = new Map(gridLayouts[bp].map((i) => [i.i, i]));
    const moved = current.some((c) => {
      const b = before.get(c.i);
      return !b || b.x !== c.x || b.y !== c.y || b.w !== c.w || b.h !== c.h;
    });
    if (moved) persist(applyGrid(layout, bp, current));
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
            <p className="mr-auto text-xs text-[var(--muted)]">
              {bp === "sm" ? "Use the arrows to reorder. Changes save automatically." : "Drag widgets by their title, resize from the corner. Changes save automatically."}
            </p>
            <Button size="sm" variant="secondary" onClick={() => setGallery(true)}><Plus /> Add widget</Button>
            {!isDefault && <Button size="sm" variant="ghost" onClick={() => setConfirmReset(true)}><RotateCcw /> Reset</Button>}
            <Button size="sm" onClick={done}><Check /> Done</Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => { setEditing(true); announce("Customizing your dashboard."); }}><LayoutGrid /> Customize</Button>
        )}
      </div>

      {visible.length === 0 ? (
        <KiriEmpty title="Your dashboard is empty" description="Add widgets from your modules to see what matters at a glance."
          action={<Button size="sm" onClick={() => { setEditing(true); setGallery(true); }}><Plus /> Add widgets</Button>} />
      ) : bp === "sm" ? (
        <ol className="grid gap-3" aria-label="Dashboard widgets">
          {order.map((id, idx) => {
            const spec = specs.get(id)!;
            const it = byId.get(id)!;
            return (
              <li key={id} style={{ height: Math.max(4, it.h) * ROW_HEIGHT + (Math.max(4, it.h) - 1) * MARGIN }}>
                <WidgetFrame ws={ws} spec={spec} Component={components.get(id)} editing={editing} size={{ w: 1, h: Math.max(4, it.h) }} onRemove={() => remove(spec)}
                  controls={<>
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${spec.title} up`} disabled={idx === 0} onClick={() => move(spec, -1)}><ArrowUp /></Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${spec.title} down`} disabled={idx === order.length - 1} onClick={() => move(spec, 1)}><ArrowDown /></Button>
                  </>} />
              </li>
            );
          })}
        </ol>
      ) : (
        <Grid
          className={cn("dash-grid", editing && "editing")}
          layouts={gridLayouts}
          breakpoints={{ lg: 1024, md: 0 }}
          cols={{ lg: DESKTOP_COLS, md: TABLET_COLS }}
          rowHeight={ROW_HEIGHT}
          margin={[MARGIN, MARGIN]}
          containerPadding={[0, 0]}
          isDraggable={editing}
          isResizable={editing}
          resizeHandles={["se"]}
          draggableHandle=".drag-handle"
          draggableCancel=".no-drag"
          onLayoutChange={onLayoutChange}
          useCSSTransforms={!reduced}
          measureBeforeMount
        >
          {visible.map((id) => {
            const it = byId.get(id)!;
            const spec = specs.get(id)!;
            return (
              <div key={id}>
                <WidgetFrame ws={ws} spec={spec} Component={components.get(id)} editing={editing}
                  size={{ w: it.w, h: it.h }} onRemove={() => remove(spec)} />
              </div>
            );
          })}
        </Grid>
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
