"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EditorContent, useEditor, type JSONContent } from "@tiptap/react";
import { formatDistanceToNow } from "date-fns";
import { PanelRight, Star, Trash2, X } from "lucide-react";
import { Badge, Button, Card, CardContent, Input, cn } from "@aayama/ui";
import {
  ApiError, ErrorState, LinkedItemsPanel, LoadingRows, toast, usePermission, type ModulePageProps,
} from "@aayama/sdk";
import { displayTitle, noteKeys, notesApi, type Note, type NotePatch } from "./api";
import { editorExtensions } from "./extensions";
import { BlockHandles, BubbleToolbar, LinkEditor, ShortcutHelp, SlashMenu, type KeyHandler, type LinkTarget } from "./menus";
import { proseClass, proseCss } from "./prose";

const SAVE_DELAY = 800;
type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";

const isMod = (e: KeyboardEvent | React.KeyboardEvent) => e.metaKey || e.ctrlKey;

// ------------------------------------------------------------------ tags
function TagEditor({ tags, onChange, disabled }: { tags: string[]; onChange: (t: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = React.useState("");
  const add = () => {
    const t = draft.trim().replace(/^#/, "").toLowerCase().replace(/\s+/g, "-").slice(0, 40);
    if (t && !tags.includes(t)) onChange([...tags, t]);
    setDraft("");
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="Tags">
      {tags.map((t) => (
        <Badge key={t} className="max-w-[16rem] gap-1" title={`#${t}`}><span className="min-w-0 truncate">#{t}</span>
          {!disabled && <button type="button" onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`Remove tag ${t}`} className="shrink-0 rounded hover:text-[var(--danger)]"><X className="size-3" /></button>}
        </Badge>
      ))}
      {!disabled && (
        <>
          <label htmlFor="note-tag" className="sr-only">Add a tag</label>
          <input id="note-tag" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="+ tag" maxLength={40}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } }} onBlur={() => draft.trim() && add()}
            className={cn("h-6 w-24 rounded border border-transparent bg-transparent text-xs placeholder:text-[var(--muted)] hover:border-[var(--border)] hover:px-1 focus-visible:border-[var(--border)] focus-visible:px-1 focus-visible:outline-none", tags.length ? "px-1" : "px-0")} />
        </>
      )}
    </div>
  );
}

function SaveIndicator({ state, at }: { state: SaveState; at: string }) {
  const text = state === "saving" ? "Saving…" : state === "dirty" ? "Unsaved changes" : state === "error" ? "Couldn't save — will retry"
    : state === "conflict" ? "Changed elsewhere" : "Saved";
  return (
    <span role="status" aria-live="polite" title={state === "saved" ? `Saved ${formatDistanceToNow(new Date(at), { addSuffix: true })}` : undefined}
      className={cn("shrink-0 whitespace-nowrap text-xs", state === "error" || state === "conflict" ? "text-[var(--danger)]" : "text-[var(--muted)]")}>{text}</span>
  );
}

// ------------------------------------------------------------------ editor body (mounted once per loaded note)
function NoteEditor({ ws, note, etag: initialEtag, onReload }: { ws: ModulePageProps["workspace"]; note: Note; etag: string | null; onReload: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const canEdit = usePermission("note.update", { projectId: note.project_id });
  const canDelete = usePermission("note.delete", { projectId: note.project_id });
  const [title, setTitle] = React.useState(note.title);
  const [tags, setTags] = React.useState(note.tags);
  const [fav, setFav] = React.useState(note.is_favourite);
  const [state, setState] = React.useState<SaveState>("saved");
  const [savedAt, setSavedAt] = React.useState(note.updated_at);
  const [slugDraft, setSlugDraft] = React.useState<string | null>(null);
  const etag = React.useRef(initialEtag);
  const pending = React.useRef<NotePatch>({});
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = React.useRef(false);
  const conflict = React.useRef(false);
  const slugRef = React.useRef(note.slug);

  const flush = React.useCallback(async (): Promise<void> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (inFlight.current || conflict.current || !Object.keys(pending.current).length) return;
    const body = pending.current;
    pending.current = {};
    inFlight.current = true;
    let retryDelay = SAVE_DELAY;
    setState("saving");
    try {
      const res = await notesApi.update(ws.id, note.id, body, etag.current);
      etag.current = res.etag;
      setSavedAt(res.data.updated_at);
      qc.setQueryData(noteKeys.slug(ws.id, res.data.slug), res);
      qc.invalidateQueries({ queryKey: [...noteKeys.all(ws.id), "list"] });
      if (res.data.slug !== slugRef.current) {
        slugRef.current = res.data.slug;
        router.replace(`/w/${ws.slug}/notes/${res.data.slug}`, { scroll: false });
      }
      setState(Object.keys(pending.current).length ? "dirty" : "saved");
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) { conflict.current = true; setState("conflict"); }
      else if (e instanceof ApiError && e.status < 500) {
        // rejected (invalid content, slug taken, no permission): don't retry the same body
        setState("error");
        toast.error(e.message);
      } else {
        pending.current = { ...body, ...pending.current }; // network/server error: keep and retry later
        setState("error");
        retryDelay = 5000;
      }
    } finally {
      inFlight.current = false;
    }
    if (Object.keys(pending.current).length) timer.current = setTimeout(() => void flush(), retryDelay);
  }, [note.id, qc, router, ws.id, ws.slug]);

  const queue = React.useCallback((patch: NotePatch, immediate = false) => {
    pending.current = { ...pending.current, ...patch };
    setState((s) => (s === "conflict" ? s : "dirty"));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), immediate ? 0 : SAVE_DELAY);
  }, [flush]);

  const keyHandler = React.useRef<KeyHandler | null>(null);
  const actions = React.useRef({ openLink: () => {}, focusTitle: () => {} });
  const titleRef = React.useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  const [linkTarget, setLinkTarget] = React.useState<LinkTarget | null>(null);
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [detailsOpen, setDetailsOpen] = React.useState(false);

  const editor = useEditor({
    extensions: editorExtensions,
    content: note.content as JSONContent,
    editable: canEdit,
    immediatelyRender: false,
    editorProps: {
      attributes: { class: proseClass, "aria-label": "Note body", "aria-multiline": "true", role: "textbox" },
      handleKeyDown: (view, event) => {
        if (keyHandler.current?.(event)) return true; // open slash menu owns arrows/enter/esc
        if (isMod(event) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
          event.stopPropagation(); // keep the global command palette closed while editing
          actions.current.openLink();
          return true;
        }
        if (event.key === "ArrowUp" && !event.shiftKey && !isMod(event)) {
          const { $from, empty } = view.state.selection;
          if (empty && $from.depth === 1 && $from.index(0) === 0 && view.endOfTextblock("up")) {
            actions.current.focusTitle();
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => queue({ content: e.getJSON() }),
  });
  React.useEffect(() => { editor?.setEditable(canEdit); }, [editor, canEdit]);

  React.useEffect(() => {
    actions.current = {
      openLink: () => {
        if (!editor?.isEditable) return;
        if (editor.isActive("link")) editor.chain().extendMarkRange("link").run();
        const { from, to } = editor.state.selection;
        setLinkTarget({ from, to, href: (editor.getAttributes("link").href as string | undefined) ?? "" });
      },
      focusTitle: () => {
        const t = titleRef.current;
        if (!t) return;
        t.focus();
        t.setSelectionRange(t.value.length, t.value.length);
      },
    };
  }, [editor]);

  // page-level shortcuts: help, save now
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isMod(e) || e.altKey) return;
      if (e.key === "/") { e.preventDefault(); setHelpOpen((o) => !o); }
      else if (e.key.toLowerCase() === "s" && !e.shiftKey) { e.preventDefault(); void flush(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flush]);

  // a brand-new note starts in the title
  React.useEffect(() => {
    if (canEdit && !note.title.trim() && !note.content?.content?.length) titleRef.current?.focus();
  }, [canEdit, note.title, note.content]);

  // auto-grow the title
  React.useLayoutEffect(() => {
    const t = titleRef.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight}px`;
  }, [title]);

  const toggleFav = useMutation({
    mutationFn: (on: boolean) => notesApi.favourite(ws.id, note.id, on),
    onMutate: (on) => setFav(on),
    onError: (_e, on) => { setFav(!on); toast.error("Couldn't update favourites"); },
    onSettled: () => qc.invalidateQueries({ queryKey: [...noteKeys.all(ws.id), "list"] }),
  });
  const del = useMutation({
    mutationFn: () => notesApi.remove(ws.id, note.id),
    onSuccess: () => { pending.current = {}; qc.invalidateQueries({ queryKey: noteKeys.all(ws.id) }); toast.success("Note deleted"); router.push(`/w/${ws.slug}/notes`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete"),
  });

  React.useEffect(() => { document.title = `${displayTitle(title)} · ${ws.name}`; }, [title, ws.name]);

  const enterBody = () => editor?.chain().focus("start").run();
  const detailsId = `note-details-${note.id}`;

  return (
    <div className={cn("grid gap-6", detailsOpen && "xl:grid-cols-[minmax(0,1fr)_18rem]")}>
      <style>{proseCss}</style>
      <div className="min-w-0">
        <div className="mb-4 flex min-h-8 flex-wrap items-center gap-1">
          <nav aria-label="Breadcrumb" className="mr-auto min-w-0 flex-1 truncate text-sm text-[var(--muted)]" title={displayTitle(title)}>
            <Link href={`/w/${ws.slug}/notes`} className="hover:text-[var(--fg)] hover:underline">Notes</Link>
            <span aria-hidden> / </span><span className="text-[var(--fg-2)]">{displayTitle(title)}</span>
          </nav>
          <SaveIndicator state={state} at={savedAt} />
          <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} />
          <Button variant="ghost" size="icon" aria-pressed={fav} aria-label={fav ? "Remove from favourites" : "Add to favourites"}
            title={fav ? "Remove from favourites" : "Add to favourites"} onClick={() => toggleFav.mutate(!fav)}>
            <Star className={cn(fav && "fill-[var(--warning)] text-[var(--warning)]")} />
          </Button>
          <Button variant="ghost" size="icon" aria-expanded={detailsOpen} aria-controls={detailsId} aria-label="Page details"
            title="Page details" onClick={() => setDetailsOpen((o) => !o)}>
            <PanelRight />
          </Button>
        </div>

        <article className="mx-auto w-full max-w-[46rem]">
          {state === "conflict" && (
            <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-sm">
              <span className="min-w-0 flex-1">Someone else changed this note while you were editing. Reload to see the latest version — your unsaved changes here will be discarded.</span>
              <Button size="sm" onClick={onReload}>Reload note</Button>
            </div>
          )}
          <label htmlFor="note-title" className="sr-only">Title</label>
          <textarea id="note-title" ref={titleRef} rows={1} value={title} readOnly={!canEdit} maxLength={200} placeholder="Untitled"
            onChange={(e) => { const v = e.target.value.replace(/\r?\n/g, " "); setTitle(v); queue({ title: v }); }}
            onKeyDown={(e) => {
              const t = e.currentTarget;
              if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); enterBody(); }
              else if (e.key === "ArrowDown" && t.selectionStart === t.value.length) { e.preventDefault(); enterBody(); }
            }}
            className="block w-full resize-none overflow-hidden bg-transparent px-0.5 text-3xl font-bold leading-tight tracking-tight [overflow-wrap:anywhere] placeholder:text-[var(--muted)] placeholder:opacity-60 focus-visible:outline-none sm:text-4xl" />
          <div className="mb-5 mt-2.5 flex min-h-6 items-center px-0.5">
            <TagEditor tags={tags} disabled={!canEdit} onChange={(t) => { setTags(t); queue({ tags: t }, true); }} />
          </div>
          <div ref={bodyRef} className="relative md:-ml-14 md:pl-14">
            {editor ? (
              <>
                {canEdit && <BlockHandles editor={editor} container={bodyRef} />}
                <EditorContent editor={editor} />
                {canEdit && <SlashMenu editor={editor} keyHandler={keyHandler} />}
                {canEdit && !linkTarget && <BubbleToolbar editor={editor} onLink={() => actions.current.openLink()} />}
                {linkTarget && <LinkEditor key={`${linkTarget.from}:${linkTarget.to}`} editor={editor} target={linkTarget} onClose={() => setLinkTarget(null)} />}
              </>
            ) : <LoadingRows rows={4} />}
          </div>
        </article>
      </div>

      {detailsOpen && (
        <aside id={detailsId} className="grid min-w-0 content-start gap-4 xl:sticky xl:top-4 xl:self-start" aria-label="Note details">
          <Card><CardContent className="grid gap-3 pt-4 text-sm">
            <div>
              <p className="text-xs font-medium text-[var(--muted)]">Address</p>
              {slugDraft === null ? (
                <p className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate font-mono text-[13px]" title={`notes/${slugRef.current}`}>notes/{slugRef.current}</span>
                  {canEdit && <Button variant="link" size="sm" className="shrink-0" onClick={() => setSlugDraft(slugRef.current)}>Change</Button>}</p>
              ) : (
                <form className="mt-1 flex min-w-0 gap-1" onSubmit={(e) => {
                  e.preventDefault();
                  const s = slugDraft.trim().toLowerCase();
                  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)) { toast.error("Use lowercase letters, numbers and hyphens."); return; }
                  setSlugDraft(null);
                  if (s !== slugRef.current) queue({ slug: s }, true);
                }}>
                  <label htmlFor="note-slug" className="sr-only">Note address</label>
                  <Input id="note-slug" className="h-8" value={slugDraft} maxLength={64} onChange={(e) => setSlugDraft(e.target.value)} autoFocus />
                  <Button size="sm" type="submit">Save</Button>
                </form>
              )}
              <p className="mt-1 text-xs text-[var(--muted)]">Old links keep working after a change.</p>
            </div>
            <p className="text-xs text-[var(--muted)] [overflow-wrap:anywhere]">Last edited {formatDistanceToNow(new Date(savedAt), { addSuffix: true })}{note.updated_by_name ? ` · ${note.updated_by_name}` : ""}</p>
            {canDelete && (
              <Button variant="ghost" size="sm" className="justify-start text-[var(--danger)]" loading={del.isPending}
                onClick={() => confirm(`Delete “${displayTitle(title)}”? This cannot be undone.`) && del.mutate()}><Trash2 /> Delete note</Button>
            )}
          </CardContent></Card>
          <Card><CardContent className="pt-4"><LinkedItemsPanel workspace={ws} entity={{ type: "note", id: note.id }} canEdit={canEdit} /></CardContent></Card>
        </aside>
      )}
    </div>
  );
}

export function NotePage({ workspace: ws, segments }: ModulePageProps) {
  const router = useRouter();
  const slug = segments[1]!;
  const qc = useQueryClient();
  const [generation, setGeneration] = React.useState(0);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: noteKeys.slug(ws.id, slug),
    queryFn: () => notesApi.bySlug(ws.id, slug),
    staleTime: Infinity, // the editor owns the content once loaded; reload is explicit
    refetchOnWindowFocus: false,
  });
  const note = data?.data;
  React.useEffect(() => {
    if (note?.redirected) router.replace(`/w/${ws.slug}/notes/${note.slug}`);
  }, [note, router, ws.slug]);

  if (isLoading) return <div className="mx-auto max-w-[46rem] pt-12"><LoadingRows rows={8} /></div>;
  if (error || !note) return <ErrorState error={error} retry={refetch} />;
  return (
    <NoteEditor key={`${note.id}:${generation}`} ws={ws} note={note} etag={data!.etag}
      onReload={async () => { await qc.invalidateQueries({ queryKey: noteKeys.slug(ws.id, slug) }); await refetch(); setGeneration((g) => g + 1); }} />
  );
}
