"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronsLeft, ChevronsRight, Eye, EyeOff, LayoutDashboard, Pencil, Pin, Settings, Sun } from "lucide-react";
import { Button, Tooltip, cn } from "@aayama/ui";
import { api } from "@/sdk/api";
import { Icon } from "@/sdk/components";
import type { WorkspaceInfo } from "@/sdk/types";
import { navFor, type NavEntry } from "@/lib/modules";
import { WorkspaceSwitcher } from "./workspace-switcher";

interface NavPrefs { order_keys: string[]; hidden_keys: string[]; pinned: { type: string; id: string; title: string; href: string }[]; collapsed: boolean }

function applyPrefs(items: NavEntry[], prefs?: NavPrefs) {
  if (!prefs?.order_keys.length) return items;
  const rank = new Map(prefs.order_keys.map((k, i) => [k, i]));
  return [...items].sort((a, b) => (rank.get(a.key) ?? 1000 + a.order) - (rank.get(b.key) ?? 1000 + b.order));
}

export function Sidebar({ workspace }: { workspace: WorkspaceInfo | null }) {
  const pathname = usePathname();
  const qc = useQueryClient();
  const navKey = ["workspace", workspace?.id, "nav"];
  const { data: prefs } = useQuery({
    queryKey: navKey,
    queryFn: () => api.get<NavPrefs>(`/workspaces/${workspace!.id}/nav`),
    enabled: !!workspace,
  });
  const save = useMutation({
    mutationFn: (p: NavPrefs) => api.put<NavPrefs>(`/workspaces/${workspace!.id}/nav`, p),
    onMutate: async (p) => {
      await qc.cancelQueries({ queryKey: navKey });
      const prev = qc.getQueryData<NavPrefs>(navKey);
      qc.setQueryData(navKey, p);
      return { prev };
    },
    onError: (_e, _p, ctx) => ctx?.prev && qc.setQueryData(navKey, ctx.prev),
  });
  const [editing, setEditing] = React.useState(false);
  const collapsed = !!prefs?.collapsed;
  const items = workspace ? applyPrefs(navFor(workspace), prefs) : [];
  const visible = editing ? items : items.filter((i) => !prefs?.hidden_keys.includes(i.key));
  const current: NavPrefs = prefs ?? { order_keys: [], hidden_keys: [], pinned: [], collapsed: false };

  const move = (idx: number, dir: -1 | 1) => {
    const keys = items.map((i) => i.key);
    const j = idx + dir;
    if (j < 0 || j >= keys.length) return;
    [keys[idx], keys[j]] = [keys[j]!, keys[idx]!];
    save.mutate({ ...current, order_keys: keys });
  };
  const toggleHidden = (key: string) => {
    const hidden = current.hidden_keys.includes(key) ? current.hidden_keys.filter((k) => k !== key) : [...current.hidden_keys, key];
    save.mutate({ ...current, hidden_keys: hidden });
  };

  const link = (href: string, label: string, icon: React.ReactNode, exact = false) => {
    const active = exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");
    const el = (
      <Link href={href} aria-current={active ? "page" : undefined}
        className={cn("relative flex h-8 items-center gap-2.5 rounded-[var(--radius-md)] px-2 text-[13px] text-[var(--fg-2)] transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-[var(--fg)] motion-reduce:transition-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-[var(--muted)]",
          active && "bg-[var(--accent-soft)] font-medium text-[var(--accent-strong)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-strong)] [&_svg]:text-[var(--accent)]",
          collapsed && "justify-center px-0")}>
        {icon}
        {!collapsed && <span className="truncate">{label}</span>}
      </Link>
    );
    return collapsed ? <Tooltip content={label} side="right">{el}</Tooltip> : el;
  };

  return (
    <nav aria-label="Workspace" data-tour="switcher"
      className={cn("hidden md:flex h-dvh sticky top-0 shrink-0 flex-col gap-1 border-r border-[var(--border)] bg-[var(--surface)] px-2 pb-2 pt-2.5 transition-[width] duration-200 ease-out motion-reduce:transition-none",
        collapsed ? "w-14" : "w-[var(--sidebar-w)]")}>
      <WorkspaceSwitcher current={workspace} collapsed={collapsed} />
      <div className="mt-2 grid gap-0.5">
        {link("/today", "My Day", <Sun className="size-4" aria-hidden />, true)}
        {workspace && link(`/w/${workspace.slug}`, "Dashboard", <LayoutDashboard className="size-4" aria-hidden />, true)}
      </div>

      {workspace && current.pinned.length > 0 && !collapsed && (
        <div className="mt-3">
          <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">Pinned</p>
          <ul className="grid gap-0.5">
            {current.pinned.map((p) => (
              <li key={`${p.type}:${p.id}`}>{link(p.href, p.title, <Pin className="size-4" aria-hidden />)}</li>
            ))}
          </ul>
        </div>
      )}

      {workspace && (
        <div className="mt-3 flex-1 overflow-y-auto">
          {!collapsed && (
            <div className="flex items-center justify-between px-2 pb-1">
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">Modules</p>
              <button onClick={() => setEditing((e) => !e)} aria-pressed={editing}
                className={cn("rounded-[var(--radius-sm)] p-1 text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]", editing && "bg-[var(--accent-soft)] text-[var(--accent-strong)]")} aria-label={editing ? "Done editing sidebar" : "Edit sidebar"}>
                <Pencil className="size-3" />
              </button>
            </div>
          )}
          <ul className="grid gap-0.5">
            {visible.map((item, idx) => (
              <li key={item.key} className="group flex items-center gap-1">
                <div className={cn("flex-1", editing && current.hidden_keys.includes(item.key) && "opacity-50")}>
                  {link(item.href, item.label, <Icon name={item.icon} />)}
                </div>
                {editing && !collapsed && (
                  <span className="flex">
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${item.label} up`} onClick={() => move(idx, -1)} disabled={idx === 0}><ArrowUp /></Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${item.label} down`} onClick={() => move(idx, 1)} disabled={idx === visible.length - 1}><ArrowDown /></Button>
                    <Button variant="ghost" size="icon-sm" aria-label={current.hidden_keys.includes(item.key) ? `Show ${item.label}` : `Hide ${item.label}`} onClick={() => toggleHidden(item.key)}>
                      {current.hidden_keys.includes(item.key) ? <EyeOff /> : <Eye />}
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {editing && <p className="px-2 pt-2 text-xs text-[var(--muted)]">Hiding only affects your sidebar. Modules are managed in settings.</p>}
        </div>
      )}
      {!workspace && <div className="flex-1" />}

      <div className="grid gap-0.5 border-t border-[var(--border)] pt-2">
        {workspace && link(`/w/${workspace.slug}/settings`, "Settings", <Settings className="size-4" aria-hidden />)}
        {workspace && (
          <button onClick={() => save.mutate({ ...current, collapsed: !collapsed })}
            className={cn("flex h-8 items-center gap-2.5 rounded-[var(--radius-md)] px-2 text-[13px] text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] motion-reduce:transition-none", collapsed && "justify-center px-0")}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
          </button>
        )}
      </div>
    </nav>
  );
}
