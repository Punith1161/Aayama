"use client";
/** Page sidebar: quick search, favourites, recent pages, "New note" (Ctrl/Cmd+Alt+N). */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { FileText, PanelLeft, Plus, Search, Star } from "lucide-react";
import { Button, cn } from "@aayama/ui";
import { usePermission, type WorkspaceInfo } from "@aayama/sdk";
import { displayTitle, noteKeys, notesApi, type NoteFilters, type NoteSummary } from "./api";
import { useCreateNote } from "./list";
import { keysFor } from "./menus";

function PageRow({ ws, n, active, onNavigate }: { ws: WorkspaceInfo; n: NoteSummary; active: boolean; onNavigate?: () => void }) {
  return (
    <li>
      <Link href={`/w/${ws.slug}/notes/${n.slug}`} aria-current={active ? "page" : undefined} onClick={onNavigate} data-page-link
        title={displayTitle(n.title)}
        className={cn("flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-sm text-[var(--fg-2)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          active && "bg-[var(--accent-soft)] font-medium text-[var(--fg)] [&>svg:first-child]:text-[var(--accent)]")}>
        <FileText className="size-4 shrink-0 text-[var(--muted)]" aria-hidden />
        <span className={cn("min-w-0 flex-1 truncate", !n.title.trim() && "text-[var(--muted)]")}>{displayTitle(n.title)}</span>
        {n.is_favourite && <Star className="size-3 shrink-0 fill-[var(--warning)] text-[var(--warning)]" aria-label="Favourite" />}
      </Link>
    </li>
  );
}

function Section({ ws, title, filters, activeSlug, empty, onNavigate }: {
  ws: WorkspaceInfo; title: string; filters: NoteFilters; activeSlug?: string; empty?: string; onNavigate?: () => void;
}) {
  const q = useQuery({ queryKey: noteKeys.list(ws.id, filters), queryFn: () => notesApi.list(ws.id, filters) });
  const items = q.data?.items ?? [];
  if (!q.isLoading && !items.length && !empty) return null;
  const headingId = `notes-side-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section aria-labelledby={headingId} className="grid gap-0.5">
      <h2 id={headingId} className="px-2 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">{title}</h2>
      {q.isLoading ? (
        <div className="grid gap-0.5" aria-hidden>{[0, 1, 2].map((i) => <div key={i} className="h-7 animate-pulse rounded-md bg-[var(--surface-2)] motion-reduce:animate-none" />)}</div>
      ) : q.error ? (
        <p className="px-2 text-xs text-[var(--danger)]">Couldn't load pages. <button type="button" className="underline" onClick={() => q.refetch()}>Retry</button></p>
      ) : items.length ? (
        <ul className="grid gap-0.5">{items.map((n) => <PageRow key={n.id} ws={ws} n={n} active={n.slug === activeSlug} onNavigate={onNavigate} />)}</ul>
      ) : <p className="px-2 text-xs text-[var(--muted)]">{empty}</p>}
    </section>
  );
}

export function NotesSidebar({ ws, activeSlug, onNavigate }: { ws: WorkspaceInfo; activeSlug?: string; onNavigate?: () => void }) {
  const router = useRouter();
  const canCreate = usePermission("note.create");
  const create = useCreateNote(ws);
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  const listRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 200); return () => clearTimeout(t); }, [text]);
  const results = useQuery({
    queryKey: noteKeys.list(ws.id, { q, limit: 20 }),
    queryFn: () => notesApi.list(ws.id, { q, limit: 20 }),
    enabled: !!q,
  });

  const focusFirst = () => listRef.current?.querySelector<HTMLAnchorElement>("[data-page-link]")?.focus();
  const onListKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const links = Array.from(e.currentTarget.querySelectorAll<HTMLAnchorElement>("[data-page-link]"));
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    e.preventDefault();
    links[Math.max(0, Math.min(links.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };

  return (
    <nav aria-label="Notes pages" className="grid gap-1 lg:sticky lg:top-4 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden />
        <label htmlFor="notes-side-q" className="sr-only">Search pages</label>
        <input id="notes-side-q" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search pages…" autoComplete="off"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); focusFirst(); }
            else if (e.key === "Enter") {
              const first = results.data?.items[0];
              if (first) { e.preventDefault(); onNavigate?.(); router.push(`/w/${ws.slug}/notes/${first.slug}`); }
            } else if (e.key === "Escape" && text) { e.preventDefault(); setText(""); }
          }}
          className="h-8 w-full min-w-0 rounded-md border border-transparent bg-[var(--surface-2)] pl-8 pr-2 text-sm placeholder:text-[var(--muted)] focus-visible:border-[var(--border)] focus-visible:bg-[var(--surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-soft)]" />
      </div>
      {canCreate && (
        <button type="button" onClick={() => create.mutate()} disabled={create.isPending}
          title={`New note (${keysFor("Mod+Alt+N").join("+")})`}
          className="flex h-7 items-center gap-2 rounded-md px-2 text-sm text-[var(--fg-2)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-60">
          <Plus className="size-4 shrink-0" aria-hidden /> New note
        </button>
      )}
      <div ref={listRef} onKeyDown={onListKeys}>
        {q ? (
          <section aria-label="Search results" aria-live="polite" className="grid gap-0.5">
            <h2 className="px-2 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">Results</h2>
            {results.isLoading ? <p className="px-2 text-xs text-[var(--muted)]">Searching…</p>
              : results.error ? <p className="px-2 text-xs text-[var(--danger)]">Search failed.</p>
              : results.data?.items.length ? (
                <ul className="grid gap-0.5">{results.data.items.map((n) => <PageRow key={n.id} ws={ws} n={n} active={n.slug === activeSlug} onNavigate={onNavigate} />)}</ul>
              ) : <p className="px-2 text-xs text-[var(--muted)] [overflow-wrap:anywhere]">No pages match “{q}”.</p>}
          </section>
        ) : (
          <>
            <Section ws={ws} title="Favourites" filters={{ favourites: true, limit: 20 }} activeSlug={activeSlug} onNavigate={onNavigate} />
            <Section ws={ws} title="Recent" filters={{ limit: 30 }} activeSlug={activeSlug} onNavigate={onNavigate} empty="No pages yet." />
          </>
        )}
      </div>
      <Link href={`/w/${ws.slug}/notes`} onClick={onNavigate}
        className="mt-2 rounded-md px-2 py-1 text-xs text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)]">All notes, tags &amp; filters →</Link>
    </nav>
  );
}

/** Sidebar + content layout shared by the notes index and note pages. */
export function NotesShell({ ws, activeSlug, children }: { ws: WorkspaceInfo; activeSlug?: string; children: React.ReactNode }) {
  const canCreate = usePermission("note.create");
  const create = useCreateNote(ws);
  const createRef = React.useRef(create);
  createRef.current = create;
  const [open, setOpen] = React.useState(false);
  const sideId = React.useId();

  React.useEffect(() => {
    if (!canCreate) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === "KeyN") {
        e.preventDefault();
        if (!createRef.current.isPending) createRef.current.mutate();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canCreate]);
  React.useEffect(() => setOpen(false), [activeSlug]);

  return (
    <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-8">
      <div className="mb-3 lg:hidden">
        <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={sideId} onClick={() => setOpen((o) => !o)}>
          <PanelLeft /> Pages
        </Button>
      </div>
      <div id={sideId} className={cn("mb-4 rounded-lg border border-[var(--border)] p-2 lg:mb-0 lg:block lg:border-0 lg:border-r lg:rounded-none lg:p-0 lg:pr-4", open ? "block" : "hidden")}>
        <NotesSidebar ws={ws} activeSlug={activeSlug} onNavigate={() => setOpen(false)} />
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
