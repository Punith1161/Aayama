"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EditorContent, useEditor, useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { formatDistanceToNow } from "date-fns";
import {
  Bold, Code, Code2, Heading1, Heading2, Heading3, Italic, Link2, List, ListOrdered, Minus, Quote, Redo2, Star,
  Strikethrough, Trash2, Undo2, X,
} from "lucide-react";
import { Badge, Button, Card, CardContent, Input, cn } from "@aayama/ui";
import {
  ApiError, ErrorState, LinkedItemsPanel, LoadingRows, toast, usePermission, type ModulePageProps,
} from "@aayama/sdk";
import { displayTitle, noteKeys, notesApi, type Note, type NotePatch } from "./api";

const SAVE_DELAY = 800;
type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

export const editorExtensions = [
  StarterKit.configure({
    underline: false, // not in the server allow-list (§14)
    link: {
      openOnClick: false,
      autolink: true,
      defaultProtocol: "https",
      protocols: ["mailto"],
      isAllowedUri: (url, ctx) => SAFE_URL.test(url) && ctx.defaultValidate(url),
      HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
    },
  }),
];

export const proseClass = cn(
  "min-h-[50vh] max-w-none text-[15px] leading-relaxed focus:outline-none",
  "[&_h1]:mb-2 [&_h1]:mt-5 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-semibold",
  "[&_h3]:mb-1 [&_h3]:mt-3 [&_h3]:text-lg [&_h3]:font-semibold [&_p]:my-1.5",
  "[&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-0.5",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-[var(--border-strong)] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--fg-2)]",
  "[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-[var(--surface-2)] [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-sm",
  "[&_code]:rounded [&_code]:bg-[var(--surface-2)] [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em]",
  "[&_a]:text-[var(--accent)] [&_a]:underline [&_hr]:my-4 [&_hr]:border-[var(--border)]",
);

// ------------------------------------------------------------------ toolbar (roving tabindex, aria-pressed)
function Toolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"), italic: e.isActive("italic"), strike: e.isActive("strike"), code: e.isActive("code"),
      h1: e.isActive("heading", { level: 1 }), h2: e.isActive("heading", { level: 2 }), h3: e.isActive("heading", { level: 3 }),
      bullet: e.isActive("bulletList"), ordered: e.isActive("orderedList"), quote: e.isActive("blockquote"),
      codeBlock: e.isActive("codeBlock"), link: e.isActive("link"), canUndo: e.can().undo(), canRedo: e.can().redo(),
    }),
  });
  const [focus, setFocus] = React.useState(0);
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const setLink = () => {
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("Link address (https://… or mailto:…). Leave empty to remove.", prev ?? "https://");
    if (url === null) return;
    if (!url.trim()) { editor.chain().focus().extendMarkRange("link").unsetLink().run(); return; }
    if (!SAFE_URL.test(url.trim())) { toast.error("Links must start with http://, https:// or mailto:"); return; }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url.trim() }).run();
  };
  const items: { label: string; icon: React.ReactNode; active?: boolean; disabled?: boolean; run: () => void; kbd?: string }[] = [
    { label: "Bold", kbd: "Ctrl+B", icon: <Bold />, active: state.bold, run: () => editor.chain().focus().toggleBold().run() },
    { label: "Italic", kbd: "Ctrl+I", icon: <Italic />, active: state.italic, run: () => editor.chain().focus().toggleItalic().run() },
    { label: "Strikethrough", icon: <Strikethrough />, active: state.strike, run: () => editor.chain().focus().toggleStrike().run() },
    { label: "Inline code", icon: <Code />, active: state.code, run: () => editor.chain().focus().toggleCode().run() },
    { label: "Heading 1", icon: <Heading1 />, active: state.h1, run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: "Heading 2", icon: <Heading2 />, active: state.h2, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: "Heading 3", icon: <Heading3 />, active: state.h3, run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { label: "Bulleted list", icon: <List />, active: state.bullet, run: () => editor.chain().focus().toggleBulletList().run() },
    { label: "Numbered list", icon: <ListOrdered />, active: state.ordered, run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: "Quote", icon: <Quote />, active: state.quote, run: () => editor.chain().focus().toggleBlockquote().run() },
    { label: "Code block", icon: <Code2 />, active: state.codeBlock, run: () => editor.chain().focus().toggleCodeBlock().run() },
    { label: "Divider", icon: <Minus />, run: () => editor.chain().focus().setHorizontalRule().run() },
    { label: "Link", icon: <Link2 />, active: state.link, run: setLink },
    { label: "Undo", kbd: "Ctrl+Z", icon: <Undo2 />, disabled: !state.canUndo, run: () => editor.chain().focus().undo().run() },
    { label: "Redo", kbd: "Ctrl+Shift+Z", icon: <Redo2 />, disabled: !state.canRedo, run: () => editor.chain().focus().redo().run() },
  ];
  const move = (to: number) => {
    const i = (to + items.length) % items.length;
    setFocus(i);
    refs.current[i]?.focus();
  };
  return (
    <div role="toolbar" aria-label="Formatting" aria-orientation="horizontal"
      className="sticky top-0 z-10 flex flex-wrap gap-0.5 border-b border-[var(--border)] bg-[var(--surface)] p-1"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") { e.preventDefault(); move(focus + 1); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); move(focus - 1); }
        else if (e.key === "Home") { e.preventDefault(); move(0); }
        else if (e.key === "End") { e.preventDefault(); move(items.length - 1); }
      }}>
      {items.map((it, i) => (
        <button key={it.label} ref={(el) => { refs.current[i] = el; }} type="button" tabIndex={i === focus ? 0 : -1}
          aria-label={it.label} title={it.kbd ? `${it.label} (${it.kbd})` : it.label} aria-pressed={it.active ?? undefined}
          disabled={it.disabled} onFocus={() => setFocus(i)} onClick={it.run}
          className={cn("inline-flex size-8 items-center justify-center rounded text-[var(--fg-2)] hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-40 [&_svg]:size-4",
            it.active && "bg-[var(--accent-soft)] text-[var(--accent-strong)]")}>
          {it.icon}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ tags
function TagEditor({ tags, onChange, disabled }: { tags: string[]; onChange: (t: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = React.useState("");
  const add = () => {
    const t = draft.trim().replace(/^#/, "").toLowerCase().replace(/\s+/g, "-").slice(0, 40);
    if (t && !tags.includes(t)) onChange([...tags, t]);
    setDraft("");
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Tags">
      {tags.map((t) => (
        <Badge key={t} className="gap-1">#{t}
          {!disabled && <button type="button" onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`Remove tag ${t}`} className="rounded hover:text-[var(--danger)]"><X className="size-3" /></button>}
        </Badge>
      ))}
      {!disabled && (
        <>
          <label htmlFor="note-tag" className="sr-only">Add a tag</label>
          <input id="note-tag" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="+ tag" maxLength={40}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } }} onBlur={() => draft.trim() && add()}
            className="h-6 w-24 rounded border border-transparent bg-transparent px-1 text-xs hover:border-[var(--border)] focus-visible:border-[var(--border)] focus-visible:outline-none" />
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
      className={cn("text-xs", state === "error" || state === "conflict" ? "text-[var(--danger)]" : "text-[var(--muted)]")}>{text}</span>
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

  const editor = useEditor({
    extensions: editorExtensions,
    content: note.content as JSONContent,
    editable: canEdit,
    immediatelyRender: false,
    editorProps: { attributes: { class: proseClass, "aria-label": "Note body", "aria-multiline": "true", role: "textbox" } },
    onUpdate: ({ editor: e }) => queue({ content: e.getJSON() }),
  });
  React.useEffect(() => { editor?.setEditable(canEdit); }, [editor, canEdit]);

  // warn before leaving with unsaved edits; flush on unmount
  React.useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => { if (Object.keys(pending.current).length || inFlight.current) e.preventDefault(); };
    window.addEventListener("beforeunload", onUnload);
    return () => { window.removeEventListener("beforeunload", onUnload); void flush(); };
  }, [flush]);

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

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
      <div className="grid min-w-0 content-start gap-3">
        {state === "conflict" && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-sm">
            <span className="flex-1">Someone else changed this note while you were editing. Reload to see the latest version — your unsaved changes here will be discarded.</span>
            <Button size="sm" onClick={onReload}>Reload note</Button>
          </div>
        )}
        <div className="flex items-start gap-2">
          <label htmlFor="note-title" className="sr-only">Title</label>
          <input id="note-title" value={title} readOnly={!canEdit} maxLength={200} placeholder="Untitled"
            onChange={(e) => { setTitle(e.target.value); queue({ title: e.target.value }); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); editor?.commands.focus("start"); } }}
            className="min-w-0 flex-1 bg-transparent text-2xl font-semibold tracking-tight placeholder:text-[var(--muted)] focus-visible:outline-none" />
          <Button variant="ghost" size="icon" aria-pressed={fav} aria-label={fav ? "Remove from favourites" : "Add to favourites"} onClick={() => toggleFav.mutate(!fav)}>
            <Star className={cn(fav && "fill-[var(--warning)] text-[var(--warning)]")} />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <TagEditor tags={tags} disabled={!canEdit} onChange={(t) => { setTags(t); queue({ tags: t }, true); }} />
          <span className="ml-auto"><SaveIndicator state={state} at={savedAt} /></span>
        </div>
        <Card className="overflow-hidden">
          {editor && canEdit && <Toolbar editor={editor} />}
          <div className="px-4 py-3 sm:px-6">
            {editor ? <EditorContent editor={editor} /> : <LoadingRows rows={4} />}
          </div>
        </Card>
      </div>
      <aside className="grid content-start gap-4" aria-label="Note details">
        <Card><CardContent className="grid gap-3 pt-4 text-sm">
          <div>
            <p className="text-xs font-medium text-[var(--muted)]">Address</p>
            {slugDraft === null ? (
              <p className="flex items-center gap-2 break-all"><span>notes/{slugRef.current}</span>
                {canEdit && <Button variant="link" size="sm" onClick={() => setSlugDraft(slugRef.current)}>Change</Button>}</p>
            ) : (
              <form className="mt-1 flex gap-1" onSubmit={(e) => {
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
          <p className="text-xs text-[var(--muted)]">Last edited {formatDistanceToNow(new Date(savedAt), { addSuffix: true })}{note.updated_by_name ? ` · ${note.updated_by_name}` : ""}</p>
          {canDelete && (
            <Button variant="ghost" size="sm" className="justify-start text-[var(--danger)]" loading={del.isPending}
              onClick={() => confirm(`Delete “${displayTitle(title)}”? This cannot be undone.`) && del.mutate()}><Trash2 /> Delete note</Button>
          )}
        </CardContent></Card>
        <Card><CardContent className="pt-4"><LinkedItemsPanel workspace={ws} entity={{ type: "note", id: note.id }} canEdit={canEdit} /></CardContent></Card>
      </aside>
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

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 text-sm text-[var(--muted)]">
        <Link href={`/w/${ws.slug}/notes`} className="hover:underline">Notes</Link> / {note ? displayTitle(note.title) : "…"}
      </nav>
      {isLoading ? <LoadingRows rows={8} /> : error || !note ? <ErrorState error={error} retry={refetch} /> : (
        <NoteEditor key={`${note.id}:${generation}`} ws={ws} note={note} etag={data!.etag}
          onReload={async () => { await qc.invalidateQueries({ queryKey: noteKeys.slug(ws.id, slug) }); await refetch(); setGeneration((g) => g + 1); }} />
      )}
    </>
  );
}
