"use client";
import * as React from "react";
import { Responsive, WidthProvider, type Layout } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import {
  ArrowDown, ArrowUp, Check, EyeOff, GripVertical, LayoutTemplate, Lock, Move, Pencil, Plus, Redo2, RotateCcw, Save, Undo2, X,
} from "lucide-react";
import {
  Button, Card, Dialog, DialogContent, DialogFooter, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, Input, cn,
} from "@aayama/ui";
import { toast } from "sonner";
import { ApiError, request } from "@/sdk/api";
import { api } from "@/sdk/api";
import { PicoEmpty, LoadingRows } from "@/sdk/components";
import { usePermissions } from "@/sdk/hooks";
import type { FrontendModule, WidgetSpec, WorkspaceInfo } from "@/sdk/types";
import { MODULE_MANIFESTS } from "@/generated/modules";
import { useEnabledFrontendModules } from "@/lib/modules";

const Grid = WidthProvider(Responsive);

export interface GridItem { i: string; x: number; y: number; w: number; h: number }
export interface DashLayout { items: GridItem[]; md: GridItem[] | null; sm_order: string[]; hidden: string[] }
interface LayoutResponse { schema_version: number; revision: number; layout: DashLayout; is_default: boolean; migrated_from: number | null }
interface Preset { id: string; name: string; builtin: boolean; layout: DashLayout }

const HISTORY_LIMIT = 20;
const ROW_HEIGHT = 56;

/** Derive the 8-column tablet layout when the user never arranged one. */
export function deriveMd(items: GridItem[]): GridItem[] {
  return items.map((it) => {
    const w = Math.max(2, Math.min(8, Math.round((it.w * 8) / 12)));
    return { ...it, w, x: Math.min(8 - w, Math.round((it.x * 8) / 12)) };
  });
}

function useHistory(initial: DashLayout | null) {
  const [state, setState] = React.useState<{ past: DashLayout[]; present: DashLayout | null; future: DashLayout[] }>({ past: [], present: initial, future: [] });
  const set = React.useCallback((next: DashLayout) => setState((s) => (
    s.present && JSON.stringify(s.present) === JSON.stringify(next) ? s
      : { past: s.present ? [...s.past, s.present].slice(-HISTORY_LIMIT) : s.past, present: next, future: [] })), []);
  const reset = React.useCallback((l: DashLayout | null) => setState({ past: [], present: l, future: [] }), []);
  const undo = () => setState((s) => s.past.length ? { past: s.past.slice(0, -1), present: s.past.at(-1)!, future: [s.present!, ...s.future] } : s);
  const redo = () => setState((s) => s.future.length ? { past: [...s.past, s.present!], present: s.future[0]!, future: s.future.slice(1) } : s);
  return { ...state, set, reset, undo, redo, canUndo: state.past.length > 0, canRedo: state.future.length > 0 };
}

function useWidgetCatalogue(ws: WorkspaceInfo) {
  const { data: modules } = useEnabledFrontendModules(ws);
  return React.useMemo(() => {
    const specs = new Map<string, WidgetSpec & { module: string }>();
    for (const m of MODULE_MANIFESTS) if (ws.modules.includes(m.key)) for (const w of m.widgets) specs.set(w.id, { ...w, module: m.key });
    const components = new Map<string, NonNullable<FrontendModule["widgets"]>[string]>();
    for (const m of modules ?? []) for (const [id, C] of Object.entries(m.widgets ?? {})) components.set(id, C);
    return { specs, components, ready: !!modules };
  }, [modules, ws.modules]);
}

function WidgetFrame({ ws, spec, Component, editing, size, onHide, keyboard }: {
  ws: WorkspaceInfo; spec: WidgetSpec; Component?: NonNullable<FrontendModule["widgets"]>[string]; editing: boolean;
  size: { w: number; h: number }; onHide: () => void; keyboard?: React.ReactNode;
}) {
  const { data: perms } = usePermissions(ws.id);
  const allowed = spec.capabilities_required.every((c) => perms?.capabilities.includes(c));
  return (
    <Card className={cn("flex h-full flex-col overflow-hidden", editing && "ring-1 ring-[var(--accent)]/40")} aria-label={spec.title}>
      <div className="flex items-center gap-1 border-b border-[var(--border)] px-3 py-2">
        {editing && <GripVertical className="drag-handle size-4 cursor-grab text-[var(--muted)]" aria-hidden />}
        <h2 className="flex-1 truncate text-sm font-semibold">{spec.title}</h2>
        {editing && keyboard}
        {editing && <Button variant="ghost" size="icon-sm" onClick={onHide} aria-label={`Hide ${spec.title}`}><EyeOff /></Button>}
      </div>
      <div className={cn("min-h-0 flex-1 overflow-auto p-3", editing && "pointer-events-none select-none opacity-80")}>
        {perms && !allowed ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-sm text-[var(--muted)]"><Lock className="size-5" /> Not available with your role</div>
        ) : Component ? <Component workspace={ws} widgetId={spec.id} size={size} /> : <LoadingRows rows={2} />}
      </div>
    </Card>
  );
}

export function Dashboard({ workspace: ws }: { workspace: WorkspaceInfo }) {
  const qc = useQueryClient();
  const key = ["workspace", ws.id, "dashboard", "layout"];
  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const r = await request<LayoutResponse>("GET", `/workspaces/${ws.id}/dashboard/layout`);
      return r.data;
    },
  });
  const presets = useQuery({
    queryKey: ["workspace", ws.id, "dashboard", "presets"],
    queryFn: () => api.get<Preset[]>(`/workspaces/${ws.id}/dashboard/presets`),
  });
  const { specs, components } = useWidgetCatalogue(ws);
  const [editing, setEditing] = React.useState(false);
  const history = useHistory(null);
  const [announce, setAnnounce] = React.useState("");
  const [grabbed, setGrabbed] = React.useState<string | null>(null);
  const [presetName, setPresetName] = React.useState<string | null>(null);
  const [bp, setBp] = React.useState<"lg" | "md" | "sm">("lg");
  const reduced = useReducedMotion();

  React.useEffect(() => { if (data && !editing) history.reset(data.layout); }, [data, editing]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (data?.migrated_from) toast.info("Your dashboard layout was upgraded to the latest format."); }, [data?.migrated_from]);
  React.useEffect(() => {
    const mq = (q: string) => window.matchMedia(q).matches;
    const update = () => setBp(mq("(min-width: 1024px)") ? "lg" : mq("(min-width: 640px)") ? "md" : "sm");
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const save = useMutation({
    mutationFn: (layout: DashLayout) => request<LayoutResponse>("PUT", `/workspaces/${ws.id}/dashboard/layout`,
      { body: layout, etag: `"layout-${data?.revision ?? 0}"` }),
    onMutate: async (layout) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<LayoutResponse>(key);
      if (prev) qc.setQueryData(key, { ...prev, layout });
      return { prev };
    },
    onSuccess: (r) => qc.setQueryData(key, r.data),
    onError: (e, _l, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast.error(e instanceof ApiError && e.status === 412 ? e.message : "Couldn't save your layout");
      qc.invalidateQueries({ queryKey: key });
    },
  });
  const reset = useMutation({
    mutationFn: () => api.del(`/workspaces/${ws.id}/dashboard/layout`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const savePreset = useMutation({
    mutationFn: (name: string) => api.post(`/workspaces/${ws.id}/dashboard/presets`, { name, layout: history.present }),
    onSuccess: () => { toast.success("Preset saved"); setPresetName(null); presets.refetch(); },
  });

  if (isLoading || !history.present) return <LoadingRows rows={6} />;
  const layout = history.present;
  const visibleItems = layout.items.filter((i) => specs.has(i.i) && !layout.hidden.includes(i.i));
  const drawer = [...specs.values()].filter((s) => !visibleItems.some((v) => v.i === s.id));
  const mdItems = (layout.md ?? deriveMd(layout.items)).filter((i) => visibleItems.some((v) => v.i === i.i));
  const smOrder = [...layout.sm_order.filter((id) => visibleItems.some((v) => v.i === id)), ...visibleItems.map((v) => v.i).filter((id) => !layout.sm_order.includes(id))];

  const update = (patch: Partial<DashLayout>) => history.set({ ...layout, ...patch });
  const hide = (id: string) => { update({ hidden: [...new Set([...layout.hidden, id])] }); setAnnounce(`${specs.get(id)?.title} hidden`); };
  const show = (spec: WidgetSpec) => {
    const bottom = layout.items.reduce((m, i) => Math.max(m, i.y + i.h), 0);
    const items = layout.items.some((i) => i.i === spec.id) ? layout.items
      : [...layout.items, { i: spec.id, x: 0, y: bottom, w: spec.default_size[0], h: spec.default_size[1] }];
    update({ items, hidden: layout.hidden.filter((h) => h !== spec.id), md: null });
    setAnnounce(`${spec.title} added`);
  };
  const onLayoutChange = (current: Layout[]) => {
    if (!editing) return;
    const toItems = (l: Layout[]) => l.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
    if (bp === "lg") {
      const others = layout.items.filter((i) => !current.some((c) => c.i === i.i));
      update({ items: [...toItems(current), ...others] });
    } else if (bp === "md") update({ md: toItems(current) });
  };
  /** Keyboard alternative to drag (§18): arrows move, Shift+arrows resize, Enter/Escape finish. */
  const keyMove = (id: string, e: React.KeyboardEvent) => {
    if (grabbed !== id) return;
    const cols = bp === "md" ? 8 : 12;
    const source = bp === "md" ? mdItems : layout.items;
    const it = source.find((i) => i.i === id);
    const spec = specs.get(id);
    if (!it || !spec) return;
    const n = { ...it };
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) {
      e.preventDefault();
      if (e.shiftKey) {
        n.w = Math.max(spec.min_size[0], Math.min(spec.max_size[0], cols - n.x, n.w + d[0]!));
        n.h = Math.max(spec.min_size[1], Math.min(spec.max_size[1], n.h + d[1]!));
      } else {
        n.x = Math.max(0, Math.min(cols - n.w, n.x + d[0]!));
        n.y = Math.max(0, n.y + d[1]!);
      }
      const next = source.map((i) => (i.i === id ? n : i));
      update(bp === "md" ? { md: next } : { items: [...next, ...layout.items.filter((i) => !next.some((x) => x.i === i.i))] });
      setAnnounce(`${spec.title}: column ${n.x + 1}, row ${n.y + 1}, ${n.w} wide, ${n.h} tall`);
    } else if (e.key === "Enter" || e.key === "Escape" || e.key === " ") {
      e.preventDefault();
      setGrabbed(null);
      setAnnounce(`${spec.title} dropped`);
    }
  };
  const moveSm = (id: string, dir: -1 | 1) => {
    const order = [...smOrder];
    const i = order.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j]!, order[i]!];
    update({ sm_order: order });
  };
  const finish = () => { save.mutate(layout); setEditing(false); setGrabbed(null); setAnnounce("Layout saved"); };
  const cancel = () => { history.reset(data!.layout); setEditing(false); setGrabbed(null); };

  const keyboardHandle = (id: string) => (
    <Button variant={grabbed === id ? "primary" : "ghost"} size="icon-sm" aria-pressed={grabbed === id}
      aria-label={grabbed === id ? `Moving ${specs.get(id)?.title}. Arrow keys move, Shift+arrows resize, Enter to drop` : `Move ${specs.get(id)?.title} with keyboard`}
      onClick={() => { setGrabbed(grabbed === id ? null : id); setAnnounce(grabbed === id ? "Dropped" : `Picked up ${specs.get(id)?.title}. Use arrow keys.`); }}
      onKeyDown={(e) => keyMove(id, e)}>
      <Move />
    </Button>
  );

  const toolbar = (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {!editing ? (
        <>
          <Button variant="secondary" size="sm" onClick={() => setEditing(true)}><Pencil /> Edit layout</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="sm"><LayoutTemplate /> Presets</Button></DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel>Apply a preset</DropdownMenuLabel>
              {(presets.data ?? []).map((p) => (
                <DropdownMenuItem key={p.id} onSelect={() => { save.mutate(p.layout); toast.success(`Applied “${p.name}”`); }}>{p.name}{!p.builtin && " ★"}</DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => reset.mutate()}><RotateCcw /> Reset to default</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : (
        <>
          <Button size="sm" onClick={finish} loading={save.isPending}><Check /> Done</Button>
          <Button variant="ghost" size="sm" onClick={cancel}><X /> Cancel</Button>
          <span className="mx-1 h-5 w-px bg-[var(--border)]" aria-hidden />
          <Button variant="ghost" size="icon-sm" onClick={history.undo} disabled={!history.canUndo} aria-label="Undo"><Undo2 /></Button>
          <Button variant="ghost" size="icon-sm" onClick={history.redo} disabled={!history.canRedo} aria-label="Redo"><Redo2 /></Button>
          <Button variant="ghost" size="sm" onClick={() => setPresetName("")}><Save /> Save as preset</Button>
          <span className="text-xs text-[var(--muted)]">Drag to move, drag the corner to resize, or use <Move className="inline size-3" /> with the keyboard.</span>
        </>
      )}
    </div>
  );

  return (
    <div>
      <div className="sr-only" aria-live="assertive">{announce}</div>
      {toolbar}
      <div className={cn("flex gap-4", editing && "flex-col lg:flex-row")}>
        <div className="min-w-0 flex-1">
          {visibleItems.length === 0 ? (
            <PicoEmpty title="Your dashboard is empty" description="Add widgets from your modules to see what matters at a glance."
              action={!editing ? <Button size="sm" onClick={() => setEditing(true)}><Plus /> Add widgets</Button> : undefined} />
          ) : bp === "sm" ? (
            <ol className="grid gap-3">
              {smOrder.map((id, idx) => {
                const spec = specs.get(id)!;
                return (
                  <li key={id} className="h-72">
                    <WidgetFrame ws={ws} spec={spec} Component={components.get(id)} editing={editing} size={{ w: 1, h: 4 }} onHide={() => hide(id)}
                      keyboard={<>
                        <Button variant="ghost" size="icon-sm" aria-label={`Move ${spec.title} up`} disabled={idx === 0} onClick={() => moveSm(id, -1)}><ArrowUp /></Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`Move ${spec.title} down`} disabled={idx === smOrder.length - 1} onClick={() => moveSm(id, 1)}><ArrowDown /></Button>
                      </>} />
                  </li>
                );
              })}
            </ol>
          ) : (
            <Grid
              className={cn("dash-grid", editing && "editing")}
              layouts={{
                lg: visibleItems.map((i) => { const s = specs.get(i.i)!; return { ...i, minW: s.min_size[0], minH: s.min_size[1], maxW: s.max_size[0], maxH: s.max_size[1] }; }),
                md: mdItems.map((i) => { const s = specs.get(i.i)!; return { ...i, minW: Math.min(8, s.min_size[0]), minH: s.min_size[1], maxW: 8, maxH: s.max_size[1] }; }),
              }}
              breakpoints={{ lg: 1024, md: 0 }}
              cols={{ lg: 12, md: 8 }}
              rowHeight={ROW_HEIGHT}
              margin={[16, 16]}
              containerPadding={[0, 0]}
              isDraggable={editing}
              isResizable={editing}
              draggableHandle=".drag-handle"
              onLayoutChange={onLayoutChange}
              useCSSTransforms={!reduced}
              measureBeforeMount
            >
              {visibleItems.map((it) => (
                <div key={it.i}>
                  <WidgetFrame ws={ws} spec={specs.get(it.i)!} Component={components.get(it.i)} editing={editing} size={{ w: it.w, h: it.h }}
                    onHide={() => hide(it.i)} keyboard={keyboardHandle(it.i)} />
                </div>
              ))}
            </Grid>
          )}
        </div>

        <AnimatePresence>
          {editing && (
            <motion.aside initial={reduced ? { opacity: 0 } : { opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: reduced ? 0 : 24 }}
              className="w-full shrink-0 lg:w-72" aria-label="Widgets drawer">
              <Card className="p-3">
                <h2 className="mb-2 text-sm font-semibold">Widgets</h2>
                {drawer.length === 0 ? <p className="text-sm text-[var(--muted)]">All widgets are on your dashboard.</p> : (
                  <ul className="grid gap-2">
                    {drawer.map((s) => (
                      <li key={s.id}>
                        <button onClick={() => show(s)} className="flex w-full items-start gap-2 rounded-md border border-dashed border-[var(--border-strong)] p-2 text-left hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                          <Plus className="mt-0.5 size-4 text-[var(--accent)]" aria-hidden />
                          <span><span className="block text-sm font-medium">{s.title}</span><span className="block text-xs text-[var(--muted)]">{s.description}</span></span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      <Dialog open={presetName !== null} onOpenChange={(o) => !o && setPresetName(null)}>
        <DialogContent title="Save as preset" description="Reuse this arrangement later from the Presets menu.">
          <form onSubmit={(e) => { e.preventDefault(); if (presetName?.trim()) savePreset.mutate(presetName.trim()); }} className="grid gap-4">
            <label htmlFor="preset-name" className="sr-only">Preset name</label>
            <Input id="preset-name" autoFocus value={presetName ?? ""} onChange={(e) => setPresetName(e.target.value)} placeholder="e.g. Month-end" maxLength={60} />
            <DialogFooter><Button type="submit" loading={savePreset.isPending}>Save preset</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
