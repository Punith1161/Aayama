"use client";
import Link from "next/link";
import { Building2, Check, ChevronsUpDown, KeyRound, Plus, User } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, cn,
} from "@aayama/ui";
import { useMe } from "@/sdk/hooks";
import type { WorkspaceInfo } from "@/sdk/types";

function Swatch({ ws, size = 22 }: { ws: Pick<WorkspaceInfo, "color" | "name">; size?: number }) {
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[11px] font-bold text-white shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08)]"
      style={{ width: size, height: size, background: ws.color }} aria-hidden>
      {ws.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function WorkspaceSwitcher({ current, collapsed }: { current: WorkspaceInfo | null; collapsed?: boolean }) {
  const { data: me } = useMe();
  const personal = me?.workspaces.filter((w) => w.type === "personal") ?? [];
  const byOrg = new Map<string, WorkspaceInfo[]>();
  for (const w of me?.workspaces ?? []) if (w.org_id) byOrg.set(w.org_name ?? "Organisation", [...(byOrg.get(w.org_name ?? "Organisation") ?? []), w]);

  const item = (w: WorkspaceInfo) => (
    <DropdownMenuItem key={w.id} asChild>
      <Link href={`/w/${w.slug}`} className="flex items-center gap-2">
        <Swatch ws={w} size={18} />
        <span className="flex-1 truncate">{w.name}</span>
        {w.id === current?.id && <Check className="text-[var(--accent)]" aria-label="Current" />}
      </Link>
    </DropdownMenuItem>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn("flex w-full items-center gap-2.5 rounded-[var(--radius-md)] border border-transparent p-1.5 text-left transition-colors duration-150 hover:border-[var(--border)] hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] data-[state=open]:border-[var(--border)] data-[state=open]:bg-[var(--surface-2)] motion-reduce:transition-none", collapsed && "justify-center")}
        aria-label={`Switch workspace (current: ${current?.name ?? "none"})`}>
        {current ? <Swatch ws={current} /> : <User className="size-5" />}
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold tracking-[-0.005em]">{current?.name ?? "Choose a workspace"}</span>
              {current && <span className="block truncate text-xs text-[var(--muted)]">{current.org_name ?? "Personal"}</span>}
            </span>
            <ChevronsUpDown className="size-4 text-[var(--muted)]" aria-hidden />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64" align="start">
        {personal.length > 0 && <DropdownMenuLabel>Personal</DropdownMenuLabel>}
        {personal.map(item)}
        {[...byOrg.entries()].map(([org, list]) => (
          <div key={org}>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center gap-1"><Building2 className="size-3" /> {org}</DropdownMenuLabel>
            {list.map(item)}
          </div>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link href="/onboarding?new=1"><Plus /> New workspace</Link></DropdownMenuItem>
        <DropdownMenuItem asChild><Link href="/join"><KeyRound /> Join an organisation</Link></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
