"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { CornerDownLeft, LayoutDashboard, Settings, Sun } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/sdk/api";
import { Icon } from "@/sdk/components";
import { useMe } from "@/sdk/hooks";
import { useUi } from "@/sdk/ui-store";
import type { EntitySummary, QuickCaptureProvider, WorkspaceInfo } from "@/sdk/types";
import { navFor, useEnabledFrontendModules } from "@/lib/modules";

function useDebounced<T>(value: T, ms = 200) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

const item = "flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-sm text-[var(--fg-2)] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-[var(--muted)] aria-selected:bg-[var(--surface-2)] aria-selected:text-[var(--fg)] data-[selected=true]:bg-[var(--surface-2)] data-[selected=true]:text-[var(--fg)] data-[disabled=true]:opacity-50";
const group = "px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--muted)]";

export function CommandPalette({ workspace }: { workspace: WorkspaceInfo | null }) {
  const router = useRouter();
  const open = useUi((s) => s.commandOpen);
  const setCommandOpen = useUi((s) => s.setCommandOpen);
  const [text, setText] = React.useState("");
  const q = useDebounced(text.trim());
  const { data: me } = useMe();
  const { data: modules } = useEnabledFrontendModules(workspace);
  const [running, setRunning] = React.useState(false);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCommandOpen(!useUi.getState().commandOpen); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCommandOpen]);
  React.useEffect(() => { if (!open) setText(""); }, [open]);

  const { data: results } = useQuery({
    queryKey: ["search", q, workspace?.id],
    queryFn: () => api.get<EntitySummary[]>("/search", { query: { q, limit: 12 } }),
    enabled: open && q.length > 1,
  });

  const providers: QuickCaptureProvider[] = (modules ?? []).flatMap((m) => m.quickCapture ?? []);
  const ranked = text.trim() && workspace
    ? providers.map((p) => ({ p, score: p.match(text.trim()) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
    : [];

  const go = (href: string) => { setCommandOpen(false); router.push(href); };

  async function capture(p: QuickCaptureProvider) {
    if (!workspace || running) return;
    setRunning(true);
    try {
      const out = await p.run(text.trim(), { workspace, navigate: go });
      toast.success(out.message ?? `${p.label}: done`, out.href ? { action: { label: "Open", onClick: () => router.push(out.href!) } } : undefined);
      setCommandOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't capture that");
    } finally {
      setRunning(false);
    }
  }

  const wsSlugById = new Map(me?.workspaces.map((w) => [w.id, w.slug]));

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setCommandOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[var(--overlay)] backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <DialogPrimitive.Content className="fixed left-1/2 top-[12vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-lg)] data-[state=open]:animate-pop-in">
          <DialogPrimitive.Title className="sr-only">Command palette</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">Search, navigate, or type something to capture it.</DialogPrimitive.Description>
          <Command shouldFilter={false} loop label="Command palette">
            <Command.Input value={text} onValueChange={setText} autoFocus
              placeholder={workspace ? "Type to capture (e.g. “Call bank tomorrow”, “₹450 lunch”) or search…" : "Search or jump to…"}
              className="h-12 w-full border-b border-[var(--border)] bg-transparent px-4 text-sm outline-none placeholder:text-[var(--muted)]" />
            <Command.List className="max-h-[60vh] overflow-y-auto p-1">
              <Command.Empty className="p-4 text-center text-sm text-[var(--muted)]">No results.</Command.Empty>
              {ranked.length > 0 && (
                <Command.Group heading="Capture — press Enter to confirm" className={group}>
                  {ranked.map(({ p }) => (
                    <Command.Item key={p.id} value={`capture-${p.id}`} onSelect={() => capture(p)} className={item} disabled={running}>
                      <CornerDownLeft className="size-4 !text-[var(--accent)]" aria-hidden />
                      <span className="flex-1">{p.preview(text.trim())}</span>
                      <span className="text-xs text-[var(--muted)]">{p.label}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {(results ?? []).length > 0 && (
                <Command.Group heading="Results" className={group}>
                  {results!.map((r) => (
                    <Command.Item key={`${r.type}:${r.id}`} value={`r-${r.type}-${r.id}`} className={item}
                      onSelect={() => go(`/w/${r.workspace_slug ?? wsSlugById.get(r.workspace_id)}/${r.path}`)}>
                      <Icon name={r.icon} className="text-[var(--muted)]" />
                      <span className="flex-1 truncate">{r.title}</span>
                      <span className="text-xs capitalize text-[var(--muted)]">{r.type.replace("_", " ")}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {!text && (
                <>
                  <Command.Group heading="Go to" className={group}>
                    <Command.Item value="today" onSelect={() => go("/today")} className={item}><Sun className="size-4" /> My Day</Command.Item>
                    {workspace && <Command.Item value="dash" onSelect={() => go(`/w/${workspace.slug}`)} className={item}><LayoutDashboard className="size-4" /> Dashboard</Command.Item>}
                    {workspace && navFor(workspace).map((n) => (
                      <Command.Item key={n.key} value={`nav-${n.key}`} onSelect={() => go(n.href)} className={item}><Icon name={n.icon} /> {n.label}</Command.Item>
                    ))}
                    {workspace && <Command.Item value="settings" onSelect={() => go(`/w/${workspace.slug}/settings`)} className={item}><Settings className="size-4" /> Workspace settings</Command.Item>}
                  </Command.Group>
                  <Command.Group heading="Workspaces" className={group}>
                    {me?.workspaces.map((w) => (
                      <Command.Item key={w.id} value={`ws-${w.id}`} onSelect={() => go(`/w/${w.slug}`)} className={item}>
                        <span className="size-3 rounded-sm" style={{ background: w.color }} aria-hidden /> {w.name}
                      </Command.Item>
                    ))}
                  </Command.Group>
                </>
              )}
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
