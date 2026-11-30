"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Clock, Play } from "lucide-react";
import { Avatar, Badge, Card, cn } from "@aayama/ui";
import {
  ApiError, ErrorState, KiriEmpty, LoadingRows, RoleChip, useModuleEnabled,
  type ProjectTabProps,
} from "@aayama/sdk";
import { formatMinutes, isoDate, tasksApi, timeAgo, tk, type TeamMember } from "./api";

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "danger" | "warning" | "success" }) {
  return (
    <div className="grid min-w-14 gap-0.5">
      <span className={cn("text-base font-semibold tabular-nums",
        tone === "danger" && "text-[var(--danger)]", tone === "warning" && "text-[var(--warning)]", tone === "success" && "text-[var(--success)]")}>{value}</span>
      <span className="whitespace-nowrap text-[11px] text-[var(--muted)]">{label}</span>
    </div>
  );
}

function MemberCard({ m, minutes, tasksHref, wsSlug }: { m: TeamMember; minutes: number | null; tasksHref: string; wsSlug: string }) {
  return (
    <Card className="grid h-full content-start gap-3 p-4">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar name={m.user.display_name} src={m.user.avatar_url} size={36} />
        <div className="grid min-w-0 flex-1">
          <span className="truncate text-sm font-semibold" title={m.user.display_name}>{m.user.display_name}</span>
          <span className="truncate text-xs text-[var(--muted)]">
            {m.last_activity_at ? <>Active {timeAgo(m.last_activity_at)}</> : "No activity yet"}
          </span>
        </div>
        {m.role && <RoleChip role={m.role} />}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <Stat label="To do" value={m.todo} />
        <Stat label="In progress" value={m.in_progress} />
        <Stat label="Blocked" value={m.blocked} tone={m.blocked ? "danger" : undefined} />
        <Stat label="Overdue" value={m.overdue} tone={m.overdue ? "danger" : undefined} />
        <Stat label="Done" value={m.done} tone={m.done_this_week ? "success" : undefined} />
        {minutes !== null && <Stat label="Time this week" value={formatMinutes(minutes)} />}
      </div>
      <div className="grid gap-1 text-xs">
        {m.current_task ? (
          <Link href={`/w/${wsSlug}/${m.current_task.path}`} className="flex min-w-0 items-center gap-1.5 hover:underline">
            <Play className="size-3 shrink-0 text-[var(--accent)]" aria-hidden />
            <span className="min-w-0 truncate" title={m.current_task.title}>Working on <b>{m.current_task.title}</b></span>
            {m.current_task.started_at && <span className="shrink-0 text-[var(--muted)]">· {timeAgo(m.current_task.started_at)}</span>}
          </Link>
        ) : <span className="text-[var(--muted)]">Not working on anything right now</span>}
        {m.not_accepted > 0 && (
          <span className="flex items-center gap-1.5 text-[var(--warning)]"><AlertTriangle className="size-3 shrink-0" aria-hidden />{m.not_accepted} not accepted yet</span>
        )}
      </div>
      <Link href={tasksHref} className="mt-auto inline-flex items-center gap-1 justify-self-start text-xs font-medium text-[var(--accent)] hover:underline">
        View {m.open} open task{m.open === 1 ? "" : "s"} <ArrowRight className="size-3" aria-hidden />
      </Link>
    </Card>
  );
}

/** Project "Team" tab: each person's workload, what they're on now, and time this week. */
export function ProjectTeam({ workspace: ws, project }: ProjectTabProps) {
  const q = useQuery({ queryKey: tk.team(ws.id, project.id), queryFn: () => tasksApi.team(ws.id, project.id), refetchInterval: 60_000 });
  const timeEnabled = useModuleEnabled("worklogs", ws);
  const weekStart = q.data?.week_start;
  const time = useQuery({
    queryKey: tk.teamTime(ws.id, project.id, weekStart ?? ""),
    queryFn: () => {
      const end = new Date(`${weekStart}T00:00:00`);
      end.setDate(end.getDate() + 6);
      return tasksApi.teamMinutes(ws.id, project.id, weekStart!, isoDate(end));
    },
    enabled: timeEnabled && !!weekStart,
  });
  const minutesOf = React.useCallback((id: string) => {
    if (!timeEnabled || time.isError) return null;
    return time.data?.members.find((x) => x.user.id === id)?.minutes ?? 0;
  }, [timeEnabled, time.data, time.isError]);
  const tasksBase = `/w/${ws.slug}/projects/${project.slug}/tasks?view=list`;

  if (q.isLoading) return <LoadingRows rows={4} />;
  if (q.error) {
    if (q.error instanceof ApiError && (q.error.status === 403 || q.error.status === 404)) {
      return <KiriEmpty icon="users" title="You can't see this team" description="Ask the project owner for access." />;
    }
    return <ErrorState error={q.error} retry={q.refetch} />;
  }
  const data = q.data!;
  if (!data.members.length) {
    return <KiriEmpty icon="users" title="No one on this team yet" description="Add members to the project, then assign them tasks to see their workload here." />;
  }
  const totals = data.members.reduce((a, m) => ({ open: a.open + m.open, overdue: a.overdue + m.overdue, blocked: a.blocked + m.blocked }), { open: 0, overdue: 0, blocked: 0 });
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
        {data.can_view_all ? (
          <>
            <Badge>{totals.open} open</Badge>
            {totals.blocked > 0 && <Badge tone="danger">{totals.blocked} blocked</Badge>}
            {totals.overdue > 0 && <Badge tone="danger">{totals.overdue} overdue</Badge>}
            {data.unassigned_open > 0 && (
              <Link href={`${tasksBase}&assignee=none`} className="hover:underline"><Badge tone="warning">{data.unassigned_open} unassigned</Badge></Link>
            )}
            {timeEnabled && <span className="ml-auto inline-flex items-center gap-1 whitespace-nowrap text-xs text-[var(--muted)]"><Clock className="size-3" aria-hidden />Time from {weekStart}</span>}
          </>
        ) : (
          <p className="text-[var(--muted)]">Your workload in this project. Owners and leads see the whole team.</p>
        )}
      </div>
      <div className="grid auto-rows-fr gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.members.map((m) => (
          <MemberCard key={m.user.id} m={m} minutes={minutesOf(m.user.id)} wsSlug={ws.slug}
            tasksHref={`${tasksBase}&assignee=${m.user.id}`} />
        ))}
      </div>
    </div>
  );
}
