"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Plus, Search, Star } from "lucide-react";
import { Badge, Button, Card, Input, cn } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, PageHeader, KiriEmpty, toast, usePermission, type ModulePageProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { displayTitle, noteKeys, notesApi, type NoteFilters, type NoteSummary } from "./api";
import { keysFor } from "./menus";

export function useCreateNote(ws: WorkspaceInfo, projectId?: string | null) {
  const router = useRouter();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => notesApi.create(ws.id, { title: "", project_id: projectId ?? null }),
    onSuccess: (n) => { qc.invalidateQueries({ queryKey: noteKeys.all(ws.id) }); router.push(`/w/${ws.slug}/notes/${n.slug}`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't create a note"),
  });
}

function NoteCard({ ws, n }: { ws: WorkspaceInfo; n: NoteSummary }) {
  const qc = useQueryClient();
  const [fav, setFav] = React.useState(n.is_favourite);
  React.useEffect(() => setFav(n.is_favourite), [n.is_favourite]);
  const toggle = useMutation({
    mutationFn: (on: boolean) => notesApi.favourite(ws.id, n.id, on),
    onMutate: (on) => setFav(on),
    onError: (_e, on) => setFav(!on),
    onSettled: () => qc.invalidateQueries({ queryKey: [...noteKeys.all(ws.id), "list"] }),
  });
  return (
    <Card interactive className="relative flex h-full flex-col gap-1.5 p-4">
      <div className="flex min-w-0 items-start gap-2">
        <Link href={`/w/${ws.slug}/notes/${n.slug}`} title={displayTitle(n.title)} className={cn("min-w-0 flex-1 truncate font-medium after:absolute after:inset-0 after:rounded-[inherit] hover:underline", !n.title.trim() && "text-[var(--muted)]")}>
          {displayTitle(n.title)}
        </Link>
        <button type="button" onClick={() => toggle.mutate(!fav)} aria-pressed={fav} aria-label={fav ? `Unstar ${displayTitle(n.title)}` : `Star ${displayTitle(n.title)}`}
          className="relative z-10 -mr-0.5 shrink-0 rounded p-0.5 text-[var(--muted)] hover:text-[var(--warning)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <Star className={cn("size-4", fav && "fill-[var(--warning)] text-[var(--warning)]")} />
        </button>
      </div>
      {n.excerpt && <p className="line-clamp-2 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">{n.excerpt}</p>}
      <div className="mt-auto flex min-w-0 items-center gap-1.5 pt-1 text-xs text-[var(--muted)]">
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5 [&>*]:max-w-[10rem]">{n.tags.map((t) => <Badge key={t}>{`#${t}`}</Badge>)}</div>
        <span className="shrink-0 whitespace-nowrap">{formatDistanceToNow(new Date(n.updated_at), { addSuffix: true })}</span>
      </div>
    </Card>
  );
}

export function NotesList({ ws, filters, emptyAction }: { ws: WorkspaceInfo; filters: NoteFilters; emptyAction?: React.ReactNode }) {
  const q = useInfiniteQuery({
    queryKey: noteKeys.list(ws.id, filters),
    queryFn: ({ pageParam }) => notesApi.list(ws.id, { ...filters, limit: 30 }, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  if (q.isLoading) return <LoadingRows rows={6} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  if (!items.length) {
    const filtered = !!(filters.q || filters.tag || filters.favourites);
    return <KiriEmpty icon="notebook" title={filtered ? "No notes match" : "No notes yet"}
      description={filtered ? "Try different words or clear the filters." : "Capture ideas, meeting notes and plans. Type “note: …” in the command palette (Ctrl K) to jot one down fast."}
      action={filtered ? undefined : emptyAction} />;
  }
  return (
    <>
      <div className="grid auto-rows-fr gap-3 md:grid-cols-2 xl:grid-cols-3">{items.map((n) => <NoteCard key={n.id} ws={ws} n={n} />)}</div>
      {q.hasNextPage && <div className="mt-4 text-center"><Button variant="ghost" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button></div>}
    </>
  );
}

export function NotesIndex({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const canCreate = usePermission("note.create");
  const create = useCreateNote(ws);
  const qParam = searchParams.get("q") ?? "";
  const tag = searchParams.get("tag") ?? "";
  const favourites = searchParams.get("favourites") === "true";
  const [text, setText] = React.useState(qParam);
  const tags = useQuery({ queryKey: noteKeys.tags(ws.id), queryFn: () => notesApi.tags(ws.id) });

  const go = React.useCallback((patch: Record<string, string | null>) => {
    const p = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(patch)) { if (!v) p.delete(k); else p.set(k, v); }
    router.replace(`/w/${ws.slug}/notes${p.toString() ? `?${p}` : ""}`, { scroll: false });
  }, [router, searchParams, ws.slug]);

  React.useEffect(() => {
    if (text.trim() === qParam) return;
    const t = setTimeout(() => go({ q: text.trim() || null }), 300);
    return () => clearTimeout(t);
  }, [text, qParam, go]);

  const newBtn = canCreate
    ? <Button onClick={() => create.mutate()} loading={create.isPending} title={`New note (${keysFor("Mod+Alt+N").join("+")})`}><Plus /> New note</Button>
    : undefined;
  return (
    <>
      <PageHeader title="Notes" icon="notebook" description="Ideas, meeting notes and plans." actions={newBtn} />
      <div className="mb-4 grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-[1_1_14rem]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden />
            <label htmlFor="notes-q" className="sr-only">Search notes</label>
            <Input id="notes-q" type="search" className="pl-8" placeholder="Search titles and text…  (use quotes for phrases, -word to exclude)"
              value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <Button variant={favourites ? "primary" : "secondary"} size="sm" aria-pressed={favourites} onClick={() => go({ favourites: favourites ? null : "true" })}>
            <Star /> Favourites
          </Button>
        </div>
        {(tags.data ?? []).length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by tag">
            {tags.data!.map((t) => (
              <button key={t.tag} type="button" aria-pressed={tag === t.tag} onClick={() => go({ tag: tag === t.tag ? null : t.tag })}
                title={`#${t.tag}`} className={cn("inline-flex max-w-[14rem] items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  tag === t.tag ? "border-transparent bg-[var(--accent)] text-[var(--accent-fg)]" : "border-[var(--border)] hover:bg-[var(--surface-2)]")}>
                <span className="min-w-0 truncate">#{t.tag}</span> <span className="shrink-0 tabular-nums opacity-70">{t.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <NotesList ws={ws} filters={{ q: qParam || undefined, tag: tag || undefined, favourites }} emptyAction={newBtn} />
    </>
  );
}
