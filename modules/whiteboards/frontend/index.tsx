"use client";
import * as React from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import {
  Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, Popover, PopoverContent, PopoverTrigger,
} from "@aayama/ui";
import {
  ErrorState, Icon, LinkedItemsPanel, LoadingRows, PageHeader, KiriEmpty, defineModule, newIdempotencyKey, toast,
  useNavigate, usePermission, type ModulePageProps, type ProjectTabProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { boardsApi, svgDataUrl, type BoardSummary } from "./api";
import type { SaveStatus } from "./canvas";

const BoardCanvas = dynamic(() => import("./canvas"), { ssr: false, loading: () => <LoadingRows rows={6} /> });

function NewBoardDialog({ workspace: ws, projectId, open, onOpenChange }: { workspace: WorkspaceInfo; projectId?: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = React.useState("");
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const create = useMutation({
    mutationFn: () => boardsApi.create(ws.id, { title: title.trim(), project_id: projectId ?? null }, idem),
    onSuccess: (b) => {
      qc.invalidateQueries({ queryKey: ["workspace", ws.id, "whiteboards"] });
      onOpenChange(false); setTitle(""); setIdem(newIdempotencyKey());
      navigate(`/w/${ws.slug}/whiteboards/${b.id}`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't create the board"),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New whiteboard">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field id="wb-title" label="Title"><Input autoFocus required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Sprint retro" /></Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!title.trim()}>Create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BoardCard({ ws, b }: { ws: WorkspaceInfo; b: BoardSummary }) {
  return (
    <li>
      <Link href={`/w/${ws.slug}/whiteboards/${b.id}`} className="group block rounded-[var(--radius-lg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
        <Card className="overflow-hidden transition-shadow group-hover:shadow-md motion-reduce:transition-none">
          <div className="flex aspect-video items-center justify-center bg-[var(--surface-2)]">
            {b.thumbnail_svg
              ? <img src={svgDataUrl(b.thumbnail_svg)} alt="" className="h-full w-full object-contain p-2" loading="lazy" />
              : <Icon name="pen-tool" className="size-8 text-[var(--muted)]" />}
          </div>
          <div className="p-3">
            <p className="truncate text-sm font-medium">{b.title}</p>
            <p className="truncate text-xs text-[var(--muted)]">
              Edited {formatDistanceToNow(new Date(b.updated_at), { addSuffix: true })}{b.updated_by_name ? ` by ${b.updated_by_name}` : ""}
            </p>
          </div>
        </Card>
      </Link>
    </li>
  );
}

function BoardGrid({ workspace: ws, projectId }: { workspace: WorkspaceInfo; projectId?: string }) {
  const [q, setQ] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const canCreate = usePermission("whiteboard.create", { projectId });
  const query = useInfiniteQuery({
    queryKey: ["workspace", ws.id, "whiteboards", { projectId: projectId ?? null, q }],
    queryFn: ({ pageParam }) => boardsApi.list(ws.id, { project_id: projectId, q: q || undefined, cursor: pageParam, limit: 24 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input aria-label="Search whiteboards" placeholder="Search boards…" className="max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="flex-1" />
        {canCreate && <Button onClick={() => setCreating(true)}><Icon name="plus" /> New board</Button>}
      </div>
      {query.isLoading ? <LoadingRows rows={4} /> : query.error ? <ErrorState error={query.error} retry={query.refetch} /> : items.length === 0 ? (
        <KiriEmpty icon="pen-tool" title={q ? "No boards match" : "No whiteboards yet"}
          description={q ? "Try a different search." : canCreate ? "Sketch ideas, diagrams and plans together." : "Boards your team creates will appear here."}
          action={!q && canCreate ? <Button onClick={() => setCreating(true)}><Icon name="plus" /> Create a board</Button> : undefined} />
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {items.map((b) => <BoardCard key={b.id} ws={ws} b={b} />)}
          </ul>
          {query.hasNextPage && (
            <div className="mt-4 text-center"><Button variant="ghost" size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>Load more</Button></div>
          )}
        </>
      )}
      <NewBoardDialog workspace={ws} projectId={projectId} open={creating} onOpenChange={setCreating} />
    </>
  );
}

const STATUS: Record<SaveStatus, { label: string; tone: "neutral" | "success" | "warning" | "danger" }> = {
  saved: { label: "Saved", tone: "success" }, unsaved: { label: "Unsaved changes", tone: "neutral" },
  saving: { label: "Saving…", tone: "neutral" }, error: { label: "Couldn't save — will retry", tone: "warning" },
  conflict: { label: "Out of date", tone: "danger" },
};

function BoardPage({ workspace: ws, boardId }: { workspace: WorkspaceInfo; boardId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["workspace", ws.id, "whiteboards", "board", boardId] as const;
  const q = useQuery({ queryKey: key, queryFn: () => boardsApi.get(ws.id, boardId), staleTime: Infinity, refetchOnWindowFocus: false });
  const projectId = q.data?.board.project_id ?? null;
  const canEdit = usePermission("whiteboard.update", { projectId });
  const canDelete = usePermission("whiteboard.delete", { projectId });
  const [status, setStatus] = React.useState<SaveStatus>("saved");
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [version, setVersion] = React.useState(0);

  const rename = useMutation({
    mutationFn: (title: string) => boardsApi.rename(ws.id, boardId, title),
    onSuccess: () => { setRenaming(null); qc.invalidateQueries({ queryKey: ["workspace", ws.id, "whiteboards"] }); },
    onError: () => toast.error("Couldn't rename the board"),
  });
  const remove = useMutation({
    mutationFn: () => boardsApi.remove(ws.id, boardId),
    onSuccess: () => { toast.success("Board deleted"); qc.invalidateQueries({ queryKey: ["workspace", ws.id, "whiteboards"] }); navigate(`/w/${ws.slug}/whiteboards`); },
    onError: () => toast.error("Couldn't delete the board"),
  });
  const reload = async () => { await qc.invalidateQueries({ queryKey: key }); setStatus("saved"); setVersion((v) => v + 1); };

  if (q.isLoading) return <LoadingRows rows={6} />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.refetch} />;
  const { board, etag } = q.data;
  const s = STATUS[status];

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm"><Link href={`/w/${ws.slug}/whiteboards`}>← Boards</Link></Button>
        {renaming !== null ? (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (renaming.trim()) rename.mutate(renaming.trim()); }}>
            <Input aria-label="Board title" autoFocus maxLength={200} value={renaming} onChange={(e) => setRenaming(e.target.value)} className="h-8 w-64" />
            <Button size="sm" type="submit" loading={rename.isPending}>Save</Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
          </form>
        ) : (
          <h1 className="text-lg font-semibold tracking-tight">
            {canEdit ? <button type="button" className="rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" onClick={() => setRenaming(board.title)} title="Rename">{board.title}</button> : board.title}
          </h1>
        )}
        {canEdit ? <Badge tone={s.tone} aria-live="polite">{s.label}</Badge> : <Badge>View only</Badge>}
        <div className="flex-1" />
        <Popover>
          <PopoverTrigger asChild><Button variant="secondary" size="sm"><Icon name="link" /> Linked items</Button></PopoverTrigger>
          <PopoverContent align="end" className="w-80"><LinkedItemsPanel workspace={ws} entity={{ type: "whiteboard", id: board.id }} canEdit={canEdit} /></PopoverContent>
        </Popover>
        {canDelete && (
          <Button variant="ghost" size="sm" aria-label="Delete board" loading={remove.isPending}
            onClick={() => { if (window.confirm(`Delete “${board.title}”? This cannot be undone.`)) remove.mutate(); }}>
            <Icon name="trash" />
          </Button>
        )}
      </div>
      {status === "conflict" && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-sm">
          <span className="flex-1">This board changed elsewhere — reload to get the latest version. Your last edits since then were not saved.</span>
          <Button size="sm" variant="secondary" onClick={reload}>Reload</Button>
        </div>
      )}
      <div className="relative h-[calc(100dvh-13rem)] min-h-[420px] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border)]">
        <BoardCanvas key={`${board.id}:${board.revision}:${version}`} workspaceId={ws.id} board={board} etag={etag ?? `"${board.revision}"`}
          readOnly={!canEdit} onStatus={setStatus} />
      </div>
    </div>
  );
}

function WhiteboardsPage({ workspace, segments }: ModulePageProps) {
  if (segments[1]) return <BoardPage workspace={workspace} boardId={segments[1]} />;
  return (
    <>
      <PageHeader title="Whiteboards" icon="pen-tool" description="Sketch, diagram and brainstorm on an infinite canvas." />
      <BoardGrid workspace={workspace} />
    </>
  );
}

function ProjectWhiteboards({ workspace, project }: ProjectTabProps) {
  return <BoardGrid workspace={workspace} projectId={project.id} />;
}

export default defineModule({
  key: "whiteboards",
  pages: { whiteboards: WhiteboardsPage },
  projectTabs: [{ key: "whiteboards", label: "Whiteboards", order: 60, Component: ProjectWhiteboards }],
});
