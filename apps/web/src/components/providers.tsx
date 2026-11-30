"use client";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "framer-motion";
import { Toaster } from "sonner";
import { TooltipProvider } from "@aayama/ui";
import { ApiError } from "@/sdk/api";
import { KiriCelebration } from "@/sdk/components";
import { useUi } from "@/sdk/ui-store";

function ThemeSync() {
  const theme = useUi((s) => s.theme);
  React.useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
  }, [theme]);
  return null;
}

/** Root flags the motion CSS keys off: Kiri switched off, tab hidden (pauses ambient loops). */
function MotionSync() {
  const kiri = useUi((s) => s.kiriEnabled);
  React.useEffect(() => {
    const root = document.documentElement;
    if (kiri) root.removeAttribute("data-kiri");
    else root.setAttribute("data-kiri", "off");
  }, [kiri]);
  React.useEffect(() => {
    const root = document.documentElement;
    const sync = () => (document.hidden ? root.setAttribute("data-page-hidden", "") : root.removeAttribute("data-page-hidden"));
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: true,
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      },
    },
  }));
  return (
    <QueryClientProvider client={client}>
      <MotionConfig reducedMotion="user">
        <TooltipProvider>
          <ThemeSync />
          <MotionSync />
          {children}
          <Toaster position="bottom-right" richColors closeButton gap={10} />
          <KiriCelebration />
        </TooltipProvider>
      </MotionConfig>
    </QueryClientProvider>
  );
}
