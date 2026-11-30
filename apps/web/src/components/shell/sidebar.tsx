"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGroup, motion } from "framer-motion";
import { ChevronsLeft, ChevronsRight, LayoutDashboard, Pin, Settings, SlidersHorizontal, Sun } from "lucide-react";
import { Tooltip, cn } from "@aayama/ui";
import { Icon } from "@/sdk/components";
import type { WorkspaceInfo } from "@/sdk/types";
import { navFor } from "@/lib/modules";
import { MODULE_PIN, applyPrefs, useNavPrefs, type NavPin } from "./nav-prefs";
import { WorkspaceSwitcher } from "./workspace-switcher";

export function Sidebar({ workspace }: { workspace: WorkspaceInfo | null }) {
  const pathname = usePathname();
  // Order / hide / pin are edited in Settings → Modules → Sidebar; the sidebar only applies them.
  const { prefs, current, save } = useNavPrefs(workspace);
  const collapsed = !!prefs?.collapsed;
  const all = workspace ? navFor(workspace) : [];
  const items = applyPrefs(all, prefs);
  const visible = items.filter((i) => !current.hidden_keys.includes(i.key));
  // Module pins follow the current workspace slug; pins of disabled modules disappear.
  const pinned = current.pinned.flatMap((p): (NavPin & { icon?: string })[] => {
    if (p.type !== MODULE_PIN) return [p];
    const n = all.find((x) => x.key === p.id);
    return n ? [{ ...p, title: n.label, href: n.href, icon: n.icon }] : [];
  });

  const link = (href: string, label: string, icon: React.ReactNode, exact = false) => {
    const active = exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");
    const el = (
      <Link href={href} aria-current={active ? "page" : undefined}
        className={cn("relative flex h-8 items-center gap-2.5 rounded-[var(--radius-md)] px-2 text-[13px] text-[var(--fg-2)] transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-[var(--fg)] motion-reduce:transition-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-[var(--muted)]",
          active && "font-medium text-[var(--accent-strong)] hover:bg-transparent hover:text-[var(--accent-strong)] [&_svg]:text-[var(--accent)]",
          collapsed && "justify-center px-0")}>
        {/* Active pill: one shared element that glides between items (layoutId). */}
        {active && (
          <motion.span layoutId="sidebar-active" aria-hidden className="absolute inset-0 rounded-[var(--radius-md)] bg-[var(--accent-soft)]"
            transition={{ type: "spring", stiffness: 520, damping: 40, mass: 0.8 }}>
            {!collapsed && <span className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--accent)]" />}
          </motion.span>
        )}
        <span className="relative flex">{icon}</span>
        {!collapsed && <span className="relative truncate">{label}</span>}
      </Link>
    );
    return collapsed ? <Tooltip content={label} side="right">{el}</Tooltip> : el;
  };

  return (
    <LayoutGroup id="sidebar">
      <nav aria-label="Workspace" data-tour="switcher"
        className={cn("hidden md:flex h-dvh sticky top-0 shrink-0 flex-col gap-1 border-r border-[var(--border)] bg-[var(--surface)] px-2 pb-2 pt-2.5 transition-[width] duration-200 ease-out motion-reduce:transition-none",
          collapsed ? "w-14" : "w-[var(--sidebar-w)]")}>
        <WorkspaceSwitcher current={workspace} collapsed={collapsed} />
        <div className="mt-2 grid gap-0.5">
          {link("/today", "My Day", <Sun className="size-4" aria-hidden />, true)}
          {workspace && link(`/w/${workspace.slug}`, "Dashboard", <LayoutDashboard className="size-4" aria-hidden />, true)}
        </div>

        {workspace && pinned.length > 0 && !collapsed && (
          <div className="mt-3">
            <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">Pinned</p>
            <ul className="grid gap-0.5">
              {pinned.map((p) => (
                <li key={`${p.type}:${p.id}`}>{link(p.href, p.title, p.icon ? <Icon name={p.icon} /> : <Pin className="size-4" aria-hidden />)}</li>
              ))}
            </ul>
          </div>
        )}

        {workspace && (
          <motion.div layoutScroll className="mt-3 flex-1 overflow-y-auto">
            {!collapsed && (
              <div className="group/modules flex items-center justify-between px-2 pb-1">
                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">Modules</p>
                <Tooltip content="Customize sidebar" side="right">
                  <Link href={`/w/${workspace.slug}/settings/modules#sidebar`} aria-label="Customize sidebar"
                    className="rounded-[var(--radius-sm)] p-1 text-[var(--muted)] opacity-70 transition-[color,background-color,opacity] duration-150 hover:bg-[var(--surface-2)] hover:text-[var(--fg)] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] group-hover/modules:opacity-100 motion-reduce:transition-none">
                    <SlidersHorizontal className="size-3" aria-hidden />
                  </Link>
                </Tooltip>
              </div>
            )}
            <ul className="grid gap-0.5">
              {visible.map((item) => (
                <li key={item.key}>{link(item.href, item.label, <Icon name={item.icon} />)}</li>
              ))}
            </ul>
          </motion.div>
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
    </LayoutGroup>
  );
}
