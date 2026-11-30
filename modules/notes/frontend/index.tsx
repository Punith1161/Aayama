"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Plus, Star } from "lucide-react";
import { Button } from "@aayama/ui";
import {
  ErrorState, LoadingRows, defineModule, usePermission,
  type ModulePageProps, type ProjectTabProps, type QuickCaptureProvider, type WidgetProps,
} from "@aayama/sdk";
import { displayTitle, docFromText, noteKeys, notesApi } from "./api";
import { NotePage } from "./editor";
import { NotesIndex, NotesList, useCreateNote } from "./list";
import { NotesShell } from "./sidebar";

function NotesRoute(props: ModulePageProps) {
  const slug = props.segments.length > 1 ? props.segments[1] : undefined;
  return (
    <NotesShell ws={props.workspace} activeSlug={slug}>
      {slug ? <NotePage {...props} /> : <NotesIndex {...props} />}
    </NotesShell>
  );
}

function NotesWidget({ workspace: ws, widgetId, size }: WidgetProps) {
  const favourites = widgetId === "notes.favourites";
  const limit = Math.max(4, size.h * 2);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: noteKeys.list(ws.id, { favourites, limit }),
    queryFn: () => notesApi.list(ws.id, { favourites, limit }),
  });
  if (isLoading) return <LoadingRows rows={3} />;
  if (error) return <ErrorState error={error} retry={refetch} />;
  const items = data?.items ?? [];
  if (!items.length) {
    return <p className="text-sm text-[var(--muted)]">{favourites ? "Star a note to pin it here." : "No notes yet."} <Link className="underline" href={`/w/${ws.slug}/notes`}>Open notes</Link></p>;
  }
  return (
    <ul className="grid gap-1.5">
      {items.map((n) => (
        <li key={n.id} className="flex items-center gap-2 text-sm">
          {n.is_favourite && <Star className="size-3.5 shrink-0 fill-[var(--warning)] text-[var(--warning)]" aria-label="Favourite" />}
          <Link href={`/w/${ws.slug}/notes/${n.slug}`} className="min-w-0 flex-1 truncate hover:underline">{displayTitle(n.title)}</Link>
          <time className="shrink-0 text-xs text-[var(--muted)]" dateTime={n.updated_at}>{new Date(n.updated_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time>
        </li>
      ))}
    </ul>
  );
}

function ProjectNotes({ workspace: ws, project }: ProjectTabProps) {
  const canCreate = usePermission("note.create", { projectId: project.id });
  const create = useCreateNote(ws, project.id);
  const btn = canCreate ? <Button size="sm" onClick={() => create.mutate()} loading={create.isPending}><Plus /> New note</Button> : undefined;
  return (
    <div className="grid gap-4">
      <div className="flex min-w-0 items-center justify-between gap-3"><h2 className="aay-section-title min-w-0 text-base font-semibold" title={`Notes in ${project.name}`}><span className="min-w-0 truncate">Notes in {project.name}</span></h2><span className="shrink-0">{btn}</span></div>
      <NotesList ws={ws} filters={{ project_id: project.id }} emptyAction={btn} />
    </div>
  );
}

const PREFIX = /^\s*(note|idea)\s*:\s*/i;

function splitCapture(text: string) {
  const kind = PREFIX.exec(text)?.[1]?.toLowerCase() ?? "note";
  const body = text.replace(PREFIX, "").trim();
  const [first = "", ...rest] = body.split(/\r?\n/);
  const title = first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
  const content = rest.length ? rest.join("\n") : first.length > 80 ? first : "";
  return { kind, title, content };
}

const capture: QuickCaptureProvider = {
  id: "notes.note",
  label: "Note",
  match: (text) => (PREFIX.test(text) && text.replace(PREFIX, "").trim() ? 0.95 : 0),
  preview: (text) => {
    const { kind, title } = splitCapture(text);
    return `${kind === "idea" ? "Idea" : "Note"}: ${title || "Untitled"}`;
  },
  run: async (text, { workspace }) => {
    const { kind, title, content } = splitCapture(text);
    const n = await notesApi.create(workspace.id, {
      title, content: content ? docFromText(content) : undefined, tags: kind === "idea" ? ["idea"] : [],
    });
    return { href: `/w/${workspace.slug}/notes/${n.slug}`, message: `Saved ${kind} “${displayTitle(n.title)}”` };
  },
};

export default defineModule({
  key: "notes",
  pages: { notes: NotesRoute },
  widgets: { "notes.recent": NotesWidget, "notes.favourites": NotesWidget },
  projectTabs: [{ key: "notes", label: "Notes", order: 40, Component: ProjectNotes }],
  quickCapture: [capture],
});
