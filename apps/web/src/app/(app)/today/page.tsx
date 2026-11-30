"use client";
import * as React from "react";
import Link from "next/link";
import { format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@aayama/ui";
import { AppShell } from "@/components/shell/app-shell";
import { PageHeader, KiriEmpty } from "@/sdk/components";
import { useMe } from "@/sdk/hooks";
import type { WorkspaceInfo } from "@/sdk/types";
import { useEnabledFrontendModules } from "@/lib/modules";

function WorkspaceToday({ ws }: { ws: WorkspaceInfo }) {
  const { data: modules } = useEnabledFrontendModules(ws);
  const sections = (modules ?? []).filter((m) => m.Today);
  if (!sections.length) return null;
  return (
    <Card className="aay-sheen h-full">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><span className="size-3 shrink-0 rounded-sm" style={{ background: ws.color }} aria-hidden />
          <Link href={`/w/${ws.slug}`} className="min-w-0 truncate hover:underline" title={ws.name}>{ws.name}</Link></CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {sections.map((m) => { const T = m.Today!; return <T key={m.key} workspace={ws} />; })}
      </CardContent>
    </Card>
  );
}

export default function TodayPage() {
  const { data: me } = useMe();
  React.useEffect(() => { document.title = "My Day · Aayama"; }, []);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const active = (me?.workspaces ?? []).filter((w) => !w.archived_at);
  return (
    <AppShell workspace={null}>
      <PageHeader title={`${greeting}, ${me?.user.display_name.split(" ")[0] ?? ""}`} description={format(new Date(), "EEEE, d MMMM")} icon="sparkles" />
      {active.length === 0 ? (
        <KiriEmpty title="No workspaces yet" description="Create your first workspace to start planning your day." action={<Link className="underline" href="/onboarding">Create a workspace</Link>} />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">{active.map((w) => <WorkspaceToday key={w.id} ws={w} />)}</div>
      )}
    </AppShell>
  );
}
