"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Cloud, FileText, Image as ImageIcon } from "lucide-react";
import { ErrorState, LoadingRows, PageHeader, defineModule, type ModulePageProps, type ProjectTabProps, type WidgetProps } from "@aayama/sdk";
import { docsApi, isImage } from "./api";
import { DocumentsBrowser } from "./browser";
import { OneDriveBrowser } from "./onedrive";
import { driveApi } from "./onedrive-api";

/** Folder and open document live in the URL (`?folder=` / `?doc=`) so links reopen the same state. */
function DocumentsPage({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const pathname = usePathname();
  const folderId = searchParams.get("folder");
  const docId = searchParams.get("doc");
  const setParam = React.useCallback((key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams.toString());
    if (value) next.set(key, value); else next.delete(key);
    const qs = next.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
  }, [pathname, router, searchParams]);
  return (
    <>
      <PageHeader title="Documents" icon="file-text" description="Workspace files in folders. Downloads use private links that expire after 5 minutes." />
      <DocumentsBrowser ws={ws} projectId={null} folderId={folderId} onFolderChange={(id) => setParam("folder", id)}
        docId={docId} onDocChange={(id) => setParam("doc", id)} />
    </>
  );
}

/** OneDrive is the project's file store when the workspace has it connected; otherwise the built-in browser. */
function ProjectDocuments({ workspace, project }: ProjectTabProps) {
  const [folderId, setFolderId] = React.useState<string | null>(null);
  const [docId, setDocId] = React.useState<string | null>(null);
  const statusQ = useQuery({
    queryKey: ["workspace", workspace.id, "documents", "onedrive", project.id, "status"],
    queryFn: () => driveApi.status(workspace.id, project.id),
    staleTime: 60_000, retry: false,
  });
  if (statusQ.isLoading) return <LoadingRows rows={4} />;
  if (statusQ.data?.connected) return <OneDriveBrowser ws={workspace} projectId={project.id} status={statusQ.data} />;
  return (
    <div className="grid gap-3">
      <p className="flex items-center gap-2 text-xs text-[var(--muted)]">
        <Cloud className="size-3.5 shrink-0" aria-hidden />
        <span>
          Connect OneDrive in{" "}
          {workspace.role === "manager"
            ? <Link className="underline hover:text-[var(--fg)]" href={`/w/${workspace.slug}/settings/connectivity`}>Settings → Connectivity</Link>
            : "Settings → Connectivity"}{" "}
          to store project files in OneDrive.
        </span>
      </p>
      <DocumentsBrowser ws={workspace} projectId={project.id} folderId={folderId} onFolderChange={setFolderId} docId={docId} onDocChange={setDocId} />
    </div>
  );
}

function RecentDocuments({ workspace: ws, size }: WidgetProps) {
  const limit = Math.max(3, Math.min(12, size.h * 2));
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["workspace", ws.id, "documents", "recent", limit],
    queryFn: () => docsApi.recent(ws.id, limit),
  });
  if (isLoading) return <LoadingRows rows={3} />;
  if (error) return <ErrorState error={error} retry={refetch} />;
  if (!data?.length) {
    return <p className="text-sm text-[var(--muted)]">No files yet. <Link className="underline" href={`/w/${ws.slug}/documents`}>Upload one</Link></p>;
  }
  return (
    <ul className="grid gap-2">
      {data.map((d) => {
        const Glyph = isImage(d.mime_type) ? ImageIcon : FileText;
        return (
          <li key={d.id} className="flex items-center gap-2 text-sm">
            <Glyph className="size-4 shrink-0 text-[var(--muted)]" aria-hidden />
            <Link href={`/w/${ws.slug}/documents?doc=${d.id}`} className="min-w-0 flex-1 truncate hover:underline" title={d.name}>{d.name}</Link>
            <time className="shrink-0 whitespace-nowrap text-xs text-[var(--muted)]" dateTime={d.created_at}>{formatDistanceToNow(new Date(d.created_at), { addSuffix: true })}</time>
          </li>
        );
      })}
    </ul>
  );
}

export default defineModule({
  key: "documents",
  pages: { documents: DocumentsPage },
  widgets: { "documents.recent": RecentDocuments },
  projectTabs: [{ key: "documents", label: "Documents", order: 40, Component: ProjectDocuments }],
});
