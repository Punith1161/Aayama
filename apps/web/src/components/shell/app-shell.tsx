"use client";
import * as React from "react";
import type { WorkspaceInfo } from "@/sdk/types";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";
import { CommandPalette } from "./command-palette";
import { Tour } from "./tour";

export function AppShell({ workspace, children }: { workspace: WorkspaceInfo | null; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh">
      <Sidebar workspace={workspace} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar workspace={workspace} />
        <main id="main" className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8">{children}</main>
      </div>
      <CommandPalette workspace={workspace} />
      <Tour />
    </div>
  );
}
