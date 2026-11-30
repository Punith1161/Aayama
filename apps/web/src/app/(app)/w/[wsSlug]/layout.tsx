"use client";
import * as React from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Archive } from "lucide-react";
import { AppShell } from "@/components/shell/app-shell";
import { api } from "@/sdk/api";
import { ErrorState, LoadingRows } from "@/sdk/components";
import { useMe } from "@/sdk/hooks";

export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const { wsSlug } = useParams<{ wsSlug: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const { data: me } = useMe();
  const ws = me?.workspaces.find((w) => w.slug === wsSlug) ?? null;

  // Unknown slug: maybe an old URL (slug history → redirect), maybe no access.
  const lookup = useQuery({
    queryKey: ["ws-by-slug", wsSlug],
    queryFn: () => api.get<{ slug: string; redirected: boolean }>(`/workspaces/by-slug/${wsSlug}`),
    enabled: !!me && !ws,
    retry: false,
  });
  React.useEffect(() => {
    if (lookup.data?.redirected) router.replace(pathname.replace(`/w/${wsSlug}`, `/w/${lookup.data.slug}`));
  }, [lookup.data, pathname, router, wsSlug]);

  React.useEffect(() => {
    if (ws) document.title = `${ws.name} · Aayama`;
  }, [ws]);

  return (
    <AppShell workspace={ws}>
      {ws?.archived_at && (
        <div role="status" className="mb-4 flex items-center gap-2 rounded-md border border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-2 text-sm text-[var(--warning)]">
          <Archive className="size-4" /> This workspace is archived and read-only.
        </div>
      )}
      {ws ? children : lookup.isLoading || lookup.data ? <LoadingRows /> : <ErrorState error={lookup.error} />}
    </AppShell>
  );
}
