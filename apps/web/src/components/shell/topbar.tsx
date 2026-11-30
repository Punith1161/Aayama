"use client";
import * as React from "react";
import Link from "next/link";
import { Bird, Building2, CircleHelp, LogOut, Menu, Moon, Plus, Search, Sun, SunMoon, User } from "lucide-react";
import {
  Avatar, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuTrigger, Kbd,
} from "@aayama/ui";
import { supabase } from "@/lib/supabase";
import { useMe } from "@/sdk/hooks";
import { useUi } from "@/sdk/ui-store";
import type { WorkspaceInfo } from "@/sdk/types";
import { navFor } from "@/lib/modules";
import { Notifications } from "./notifications";
import { useTour } from "./tour";

function UserMenu() {
  const { data: me } = useMe();
  const { theme, setTheme, kiriEnabled, setKiri } = useUi();
  if (!me) return null;
  const ThemeIcon = theme === "dark" ? Moon : theme === "light" ? Sun : SunMoon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="ml-1 rounded-full transition-shadow duration-150 hover:ring-2 hover:ring-[var(--border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]" aria-label="Account menu">
        <Avatar name={me.user.display_name || me.user.email} src={me.user.avatar_url} size={30} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="normal-case tracking-normal">{me.user.email}</DropdownMenuLabel>
        <DropdownMenuItem asChild><Link href="/account"><User /> Account</Link></DropdownMenuItem>
        {me.organisations.map((o) => (
          <DropdownMenuItem key={o.id} asChild><Link href={`/o/${o.slug}`}><Building2 /> {o.name}</Link></DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setTheme(theme === "system" ? "light" : theme === "light" ? "dark" : "system"); }}>
          <ThemeIcon /> Theme: {theme}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setKiri(!kiriEnabled); }}>
          <Bird /> Kiri: {kiriEnabled ? "on" : "off"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => useTour.getState().start()}><CircleHelp /> Replay tour</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => supabase().auth.signOut()}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileNav({ workspace }: { workspace: WorkspaceInfo | null }) {
  if (!workspace) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation"><Menu /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem asChild><Link href="/today">My Day</Link></DropdownMenuItem>
        <DropdownMenuItem asChild><Link href={`/w/${workspace.slug}`}>Dashboard</Link></DropdownMenuItem>
        {navFor(workspace).map((n) => <DropdownMenuItem key={n.key} asChild><Link href={n.href}>{n.label}</Link></DropdownMenuItem>)}
        <DropdownMenuItem asChild><Link href={`/w/${workspace.slug}/settings`}>Settings</Link></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Topbar({ workspace }: { workspace: WorkspaceInfo | null }) {
  const setOpen = useUi((s) => s.setCommandOpen);
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] px-3 backdrop-blur-md backdrop-saturate-150 md:px-6">
      <MobileNav workspace={workspace} />
      <button data-tour="palette" onClick={() => setOpen(true)}
        className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] px-3 text-[13px] text-[var(--muted)] shadow-[var(--shadow-xs)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:text-[var(--fg-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] motion-reduce:transition-none md:max-w-md">
        <Search className="size-4" aria-hidden />
        <span className="flex-1 truncate text-left">Search, capture or type / …</span>
        <Kbd>⌘K</Kbd>
      </button>
      <div className="ml-auto flex items-center gap-1">
        {workspace && (
          <Button data-tour="capture" size="sm" onClick={() => setOpen(true)} aria-label="Quick capture">
            <Plus /> <span className="hidden sm:inline">Capture</span>
          </Button>
        )}
        <Notifications />
        <UserMenu />
      </div>
    </header>
  );
}
