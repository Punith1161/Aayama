"use client";
import * as React from "react";
import Link from "next/link";
import { useInfiniteQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Avatar, Button, Card } from "@aayama/ui";
import {
  ActivityFeed, ErrorState, Icon, LoadingRows, PageHeader, KiriEmpty, api, defineModule,
  type ModulePageProps, type WidgetProps,
} from "@aayama/sdk";

interface Entry { id: string; summary: string; icon: string; path: string | null; occurred_at: string; actor_name: string | null; actor_avatar: string | null }

function ActivityPage({ workspace: ws }: ModulePageProps) {
  const q = useInfiniteQuery({
    queryKey: ["workspace", ws.id, "timeline", "page"],
    queryFn: ({ pageParam }) => api.get<{ items: Entry[]; next_cursor: string | null }>(`/workspaces/${ws.id}/timeline`, { query: { cursor: pageParam, limit: 30 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader title="Activity" icon="activity" description="Everything that changed in this workspace, newest first." />
      {q.isLoading ? <LoadingRows rows={8} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : items.length === 0 ? (
        <KiriEmpty title="Nothing has happened yet" description="Activity appears here as you and your team create and complete things." icon="activity" />
      ) : (
        <Card>
          <ol className="divide-y divide-[var(--border)]">
            {items.map((e) => (
              <li key={e.id} className="flex items-start gap-3 px-4 py-3">
                <Avatar name={e.actor_name ?? "Aayama"} src={e.actor_avatar} size={28} className="shrink-0" />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="line-clamp-3 [overflow-wrap:anywhere]"><span className="font-medium">{e.actor_name ?? "Aayama"}</span>{" "}
                    {e.path ? <Link className="hover:underline" href={`/w/${ws.slug}/${e.path}`}>{e.summary}</Link> : e.summary}</p>
                  <time className="text-xs text-[var(--muted)]" dateTime={e.occurred_at}>{formatDistanceToNow(new Date(e.occurred_at), { addSuffix: true })}</time>
                </div>
                <Icon name={e.icon} className="mt-0.5 shrink-0 text-[var(--muted)]" />
              </li>
            ))}
          </ol>
          {q.hasNextPage && (
            <div className="border-t border-[var(--border)] p-3 text-center">
              <Button variant="ghost" size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}

function RecentWidget({ workspace, size }: WidgetProps) {
  return <ActivityFeed workspace={workspace} limit={Math.max(4, size.h * 2)} />;
}

export default defineModule({
  key: "timeline",
  pages: { activity: ActivityPage },
  widgets: { "timeline.recent": RecentWidget },
});
