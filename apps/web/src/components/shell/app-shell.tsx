"use client";
import * as React from "react";
import { usePathname } from "next/navigation";
import type { WorkspaceInfo } from "@/sdk/types";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";
import { CommandPalette } from "./command-palette";
import { Tour } from "./tour";

/** Flips on every pathname change so the main content replays its fade-slide (CSS, no remount, no reflow). */
function useRouteFlip() {
  const pathname = usePathname();
  const [state, setState] = React.useState({ path: pathname, flip: false });
  if (state.path !== pathname) setState({ path: pathname, flip: !state.flip });
  return state.flip ? "b" : "a";
}

export function AppShell({ workspace, children }: { workspace: WorkspaceInfo | null; children: React.ReactNode }) {
  const routeAnim = useRouteFlip();
  return (
    <div className="flex min-h-dvh">
      <Sidebar workspace={workspace} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar workspace={workspace} />
        <main id="main" data-route-anim={routeAnim} className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8">{children}</main>
      </div>
      <CommandPalette workspace={workspace} />
      <Tour />
    </div>
  );
}
