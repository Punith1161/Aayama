"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ProgressBar } from "@aayama/ui";
import { LoadingRows, OwnerAvatar, defineModule, useMe, type ModulePageProps, type WidgetProps } from "@aayama/sdk";
import { projectsApi } from "./api";
import { ProjectDetail } from "./detail";
import { ProjectList } from "./list";

function ProjectsPage(props: ModulePageProps) {
  return props.segments.length > 1 ? <ProjectDetail {...props} /> : <ProjectList {...props} />;
}

function ProjectsWidget({ workspace: ws, widgetId }: WidgetProps) {
  const { data: me } = useMe();
  const { data, isLoading } = useQuery({
    queryKey: ["workspace", ws.id, "projects", { status: "" }],
    queryFn: () => projectsApi.list(ws.id),
  });
  if (isLoading) return <LoadingRows rows={3} />;
  const list = (data ?? []).filter((p) => widgetId === "projects.active"
    ? p.status === "active"
    : p.my_role && p.my_role !== "viewer" && (p.owner.id === me?.user.id || p.members_preview?.some((m) => m.id === me?.user.id)));
  if (!list.length) {
    return <p className="text-sm text-[var(--muted)]">{widgetId === "projects.active" ? "No active projects." : "You're not on any projects yet."} <Link className="underline" href={`/w/${ws.slug}/projects`}>View projects</Link></p>;
  }
  return (
    <ul className="grid gap-3">
      {list.slice(0, 8).map((p) => (
        <li key={p.id} className="grid gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="size-2 shrink-0 rounded-sm" style={{ background: p.color }} aria-hidden />
            <Link href={`/w/${ws.slug}/projects/${p.slug}`} title={p.name} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">{p.name}</Link>
            <OwnerAvatar person={p.owner} size={20} />
          </div>
          {p.progress && p.progress.total > 0 && <ProgressBar value={p.progress.percent} label={`${p.name} progress`} />}
        </li>
      ))}
    </ul>
  );
}

export default defineModule({
  key: "projects",
  pages: { projects: ProjectsPage },
  widgets: { "projects.active": ProjectsWidget, "projects.my_projects": ProjectsWidget },
});
