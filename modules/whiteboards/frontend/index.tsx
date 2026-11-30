"use client";
import * as React from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { ArrowLeft, Check, CloudOff, Link2, Plus, Trash2, TriangleAlert, X } from "lucide-react";
import {
  Button, Card, Dialog, DialogContent, DialogFooter, Input, Popover, PopoverContent, PopoverTrigger, Spinner, Tooltip,
} from "@aayama/ui";
import {
  ErrorState, Icon, KiriLoader, LinkedItemsPanel, LoadingRows, PageHeader, KiriEmpty, defineModule, newIdempotencyKey,
  toast, useNavigate, usePermission, type ModulePageProps, type ProjectTabProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { boardsApi, svgDataUrl, type BoardSummary } from "./api";
import type { SaveStatus } from "./canvas";
import { MAX_SNAPSHOT_BYTES, formatMb, snapshotKind } from "./scene";

const BoardCanvas = dynamic(() => import("./canvas"), {
  ssr: false,
  loading: () => <div className="grid h-full place-items-center"><KiriLoader label="Opening board" /></div>,
});

const listKey = (wsId: string) => ["workspace", wsId, "whiteboards"] as const;

// ------------------------------------------------------------------ theme (follows <html data-theme>, else the OS)

function readTheme(): "light" | "dark" {
  const t = document.documentElement.getAttribute("data-theme");
  if (t === "light" || t === "dark") return t;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function subscribeTheme(cb: () => void) {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  mq?.addEventListener("change", cb);
  return () => { mo.disconnect(); mq?.removeEventListener("change", cb); };
}

function useAppTheme() {
  return React.useSyncExternalStore(subscribeTheme, readTheme, () => "light" as const);
}

// ------------------------------------------------------------------ board list

function useCreateBoard(ws: WorkspaceInfo, projectId?: string) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const idem = React.useRef(newIdempotencyKey());
  return useMutation({
    mutationFn: () => boardsApi.create(ws.id, { title: "Untitled board", project_id: projectId ?? null }, idem.current),
    onSuccess: (b) => {
      idem.current = newIdempotencyKey();
      qc.invalidateQueries({ queryKey: listKey(ws.id) });
      navigate(`/w/${ws.slug}/whiteboards/${b.id}`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't create the board"),
  });
}

function BoardCard({ ws, b, dark }: { ws: WorkspaceInfo; b: BoardSummary; dark: boolean }) {
  return (
    <li>
      <Link href={`/w/${ws.slug}/whiteboards/${b.id}`} className="group block rounded-[var(--radius-lg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
        <Card className="overflow-hidden transition-[box-shadow,border-color] duration-150 group-hover:border-[var(--border-strong)] group-hover:shadow-md motion-reduce:transition-none">
          <div className="flex aspect-[16/10] items-center justify-center border-b border-[var(--border)] bg-[var(--surface-2)]">
            {b.thumbnail_svg
              ? <img src={svgDataUrl(b.thumbnail_svg)} alt="" loading="lazy"
                  // Same trick Excalidraw uses for its dark mode: invert the light drawing, keep hues.
                  style={dark ? { filter: "invert(93%) hue-rotate(180deg)" } : undefined}
                  className="h-full w-full object-contain p-3" />
              : <Icon name="pen-tool" className="size-8 text-[var(--muted)]" />}
          </div>
          <div className="px-3 py-2.5">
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

function NewBoardTile({ onCreate, pending }: { onCreate: () => void; pending: boolean }) {
  return (
    <li>
      <button type="button" onClick={onCreate} disabled={pending}
        className="flex h-full min-h-[11rem] w-full flex-col items-center justify-center gap-2 rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] text-sm font-medium text-[var(--fg-2)] transition-colors duration-150 hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-60 motion-reduce:transition-none">
        {pending ? <Spinner /> : <Plus className="size-6" aria-hidden />}
        New board
      </button>
    </li>
  );
}

function BoardGrid({ workspace: ws, projectId }: { workspace: WorkspaceInfo; projectId?: string }) {
  const [q, setQ] = React.useState("");
  const dark = useAppTheme() === "dark";
  const canCreate = usePermission("whiteboard.create", { projectId });
  const create = useCreateBoard(ws, projectId);
  const query = useInfiniteQuery({
    queryKey: [...listKey(ws.id), { projectId: projectId ?? null, q }],
    queryFn: ({ pageParam }) => boardsApi.list(ws.id, { project_id: projectId, q: q || undefined, cursor: pageParam, limit: 24 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const newButton = canCreate
    ? <Button onClick={() => create.mutate()} loading={create.isPending}><Icon name="plus" /> New board</Button>
    : undefined;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input aria-label="Search whiteboards" placeholder="Search boards…" className="max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="flex-1" />
        {items.length > 0 && newButton}
      </div>
      {query.isLoading ? <LoadingRows rows={4} /> : query.error ? <ErrorState error={query.error} retry={query.refetch} /> : items.length === 0 ? (
        <KiriEmpty icon="pen-tool" title={q ? "No boards match" : "No whiteboards yet"}
          description={q ? "Try a different search." : canCreate ? "Sketch ideas, diagrams and plans on an infinite, hand-drawn canvas." : "Boards your team creates will appear here."}
          action={!q ? newButton : undefined} />
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {canCreate && !q && <NewBoardTile onCreate={() => create.mutate()} pending={create.isPending} />}
            {items.map((b) => <BoardCard key={b.id} ws={ws} b={b} dark={dark} />)}
          </ul>
          {query.hasNextPage && (
            <div className="mt-4 text-center"><Button variant="ghost" size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>Load more</Button></div>
          )}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ board editor

/**
 * Stretches the editor over the whole page area (edge to edge under the top bar) regardless of the shell's
 * max-width and padding, by measuring <main> and its column. Stays in normal flow.
 */
function useFullBleed() {
  const ref = React.useRef<HTMLDivElement>(null);
  const [style, setStyle] = React.useState<React.CSSProperties | undefined>();
  React.useLayoutEffect(() => {
    const main = ref.current?.closest("main");
    const col = main?.parentElement;
    if (!main || !col) return;
    const measure = () => {
      const m = main.getBoundingClientRect();
      const c = col.getBoundingClientRect();
      const cs = getComputedStyle(main);
      const top = m.top + window.scrollY;
      setStyle({
        marginLeft: c.left - (m.left + parseFloat(cs.paddingLeft)),
        marginTop: -parseFloat(cs.paddingTop),
        marginBottom: -parseFloat(cs.paddingBottom),
        width: c.width,
        height: Math.max(360, window.innerHeight - top),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(col);
    window.addEventListener("resize", measure);
    main.addEventListener("animationend", measure);   // the shell's route transition shifts <main> briefly
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); main.removeEventListener("animationend", measure); };
  }, []);
  return { ref, style };
}

function SaveIndicator({ status, canEdit }: { status: SaveStatus; canEdit: boolean }) {
  if (!canEdit) return <span className="text-xs text-[var(--muted)]">View only</span>;
  const map: Record<SaveStatus, { label: string; icon: React.ReactNode; cls: string }> = {
    saved: { label: "Saved", icon: <Check className="size-3.5" aria-hidden />, cls: "text-[var(--muted)]" },
    unsaved: { label: "Editing…", icon: <span className="size-1.5 rounded-full bg-[var(--muted)]" aria-hidden />, cls: "text-[var(--muted)]" },
    saving: { label: "Saving…", icon: <Spinner className="size-3" />, cls: "text-[var(--muted)]" },
    error: { label: "Offline — retrying", icon: <CloudOff className="size-3.5" aria-hidden />, cls: "text-[var(--warning)]" },
    conflict: { label: "Out of date", icon: <TriangleAlert className="size-3.5" aria-hidden />, cls: "text-[var(--danger)]" },
    too_large: { label: "Not saved — too large", icon: <TriangleAlert className="size-3.5" aria-hidden />, cls: "text-[var(--danger)]" },
  };
  const s = map[status];
  return <span role="status" aria-live="polite" className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs ${s.cls}`}>{s.icon}{s.label}</span>;
}

function EditableTitle({ title, canEdit, onRename, pending }: { title: string; canEdit: boolean; onRename: (t: string) => void; pending: boolean }) {
  const [draft, setDraft] = React.useState<string | null>(null);
  const commit = () => {
    const t = draft?.trim();
    setDraft(null);
    if (t && t !== title) onRename(t);
  };
  if (!canEdit) return <h1 className="truncate text-sm font-semibold">{title}</h1>;
  if (draft !== null) {
    return (
      <Input aria-label="Board title" autoFocus maxLength={200} value={draft} onChange={(e) => setDraft(e.target.value)}
        onBlur={commit} onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } if (e.key === "Escape") setDraft(null); }}
        className="h-7 w-[min(18rem,40vw)] px-2 text-sm font-semibold" />
    );
  }
  return (
    <h1 className="min-w-0">
      <button type="button" onClick={() => setDraft(title)} title="Rename" disabled={pending}
        className="max-w-[40vw] truncate rounded-[var(--radius-sm)] px-2 py-1 text-sm font-semibold hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] sm:max-w-[24rem]">
        {title}
      </button>
    </h1>
  );
}

function Banner({ tone, children, onDismiss }: { tone: "danger" | "warning" | "neutral"; children: React.ReactNode; onDismiss?: () => void }) {
  const tones = {
    danger: "border-[var(--danger)] bg-[var(--danger-soft)]",
    warning: "border-[var(--warning)] bg-[var(--warning-soft)]",
    neutral: "border-[var(--border)] bg-[var(--surface-2)]",
  };
  return (
    <div role={tone === "neutral" ? "note" : "alert"} className={`flex flex-wrap items-center gap-3 border-b px-3 py-2 text-sm ${tones[tone]}`}>
      {children}
      {onDismiss && <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={onDismiss}><X /></Button>}
    </div>
  );
}

function BoardPage({ workspace: ws, boardId }: { workspace: WorkspaceInfo; boardId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const theme = useAppTheme();
  const bleed = useFullBleed();
  const key = [...listKey(ws.id), "board", boardId] as const;
  const q = useQuery({ queryKey: key, queryFn: () => boardsApi.get(ws.id, boardId), staleTime: Infinity, refetchOnWindowFocus: false });
  const projectId = q.data?.board.project_id ?? null;
  const canEdit = usePermission("whiteboard.update", { projectId });
  const canDelete = usePermission("whiteboard.delete", { projectId });
  const [status, setStatus] = React.useState<SaveStatus>("saved");
  const [tooLarge, setTooLarge] = React.useState<number | null>(null);
  const [legacyDismissed, setLegacyDismissed] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [version, setVersion] = React.useState(0);

  const rename = useMutation({
    mutationFn: (title: string) => boardsApi.rename(ws.id, boardId, title),
    onSuccess: (b) => {
      qc.setQueryData(key, (old: Awaited<ReturnType<typeof boardsApi.get>> | undefined) =>
        old ? { ...old, board: { ...old.board, title: b.title } } : old);
      qc.invalidateQueries({ queryKey: listKey(ws.id), predicate: (x) => x.queryKey[3] !== "board" });
    },
    onError: () => toast.error("Couldn't rename the board"),
  });
  const remove = useMutation({
    mutationFn: () => boardsApi.remove(ws.id, boardId),
    onSuccess: () => {
      toast.success("Board deleted");
      qc.removeQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: listKey(ws.id) });
      navigate(`/w/${ws.slug}/whiteboards`);
    },
    onError: () => toast.error("Couldn't delete the board"),
  });
  const reload = async () => {
    await qc.invalidateQueries({ queryKey: key });
    setStatus("saved");
    setVersion((v) => v + 1);
  };

  let body: React.ReactNode;
  if (q.isLoading) body = <div className="grid h-full place-items-center"><KiriLoader label="Opening board" /></div>;
  else if (q.error || !q.data) body = <div className="p-6"><ErrorState error={q.error} retry={q.refetch} /></div>;

  const board = q.data?.board;
  const legacy = board ? snapshotKind(board.snapshot) === "legacy" : false;

  return (
    <div ref={bleed.ref} style={bleed.style}
      className="flex h-[calc(100dvh-3.5rem)] flex-col overflow-hidden bg-[var(--bg)] max-md:-mx-4 md:-mx-8 -my-6">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--border)] bg-[var(--surface)] px-2 sm:gap-2">
        <Button asChild variant="ghost" size="sm" className="px-2">
          <Link href={`/w/${ws.slug}/whiteboards`} aria-label="Back to boards"><ArrowLeft /><span className="hidden sm:inline">Boards</span></Link>
        </Button>
        <span className="h-5 w-px bg-[var(--border)]" aria-hidden />
        {board && <EditableTitle title={board.title} canEdit={canEdit} onRename={(t) => rename.mutate(t)} pending={rename.isPending} />}
        {board && <SaveIndicator status={status} canEdit={canEdit} />}
        <div className="flex-1" />
        {board && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm" className="px-2" aria-label="Linked items"><Link2 /><span className="hidden sm:inline">Linked</span></Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80"><LinkedItemsPanel workspace={ws} entity={{ type: "whiteboard", id: board.id }} canEdit={canEdit} /></PopoverContent>
          </Popover>
        )}
        {board && canDelete && (
          <Tooltip content="Delete board" side="bottom">
            <Button variant="ghost" size="icon-sm" aria-label="Delete board" onClick={() => setConfirmDelete(true)}><Trash2 /></Button>
          </Tooltip>
        )}
      </header>

      {status === "conflict" && (
        <Banner tone="danger">
          <span className="flex-1">This board changed elsewhere. Reload to get the latest version — edits since then were not saved.</span>
          <Button size="sm" variant="secondary" onClick={reload}>Reload</Button>
        </Banner>
      )}
      {status === "too_large" && tooLarge !== null && (
        <Banner tone="danger">
          <span className="flex-1">
            This board is {formatMb(tooLarge)}, over the {formatMb(MAX_SNAPSHOT_BYTES)} limit, so recent changes aren't saved.
            Remove or shrink large images to keep saving.
          </span>
        </Banner>
      )}
      {legacy && !legacyDismissed && (
        <Banner tone="neutral" onDismiss={() => setLegacyDismissed(true)}>
          <span className="flex-1">
            This board was made with the old editor and can't be shown here.{canEdit ? " Drawing on it starts fresh and replaces the old content." : ""}
          </span>
        </Banner>
      )}

      <div className="relative isolate min-h-0 flex-1">
        {body ?? (board && (
          <BoardCanvas key={`${board.id}:${version}`} workspaceId={ws.id} board={board}
            etag={q.data?.etag ?? `"${board.revision}"`} readOnly={!canEdit} theme={theme}
            onStatus={setStatus} onSizeError={setTooLarge} />
        ))}
      </div>

      {board && (
        <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <DialogContent title="Delete this board?" description={`“${board.title}” and everything on it will be permanently deleted.`}>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Delete board</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ module

function WhiteboardsPage({ workspace, segments }: ModulePageProps) {
  if (segments[1]) return <BoardPage key={segments[1]} workspace={workspace} boardId={segments[1]} />;
  return (
    <>
      <PageHeader title="Whiteboards" icon="pen-tool" description="Sketch, diagram and brainstorm on an infinite, hand-drawn canvas." />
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
