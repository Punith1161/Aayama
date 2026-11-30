"use client";
import * as React from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import {
  ChevronRight, Download, Eye, FileText, Folder as FolderIcon, FolderInput, FolderPlus, Image as ImageIcon, LayoutGrid,
  List, MoreHorizontal, Pencil, Search, Trash2, Upload, X,
} from "lucide-react";
import {
  Button, Card, Dialog, DialogContent, DialogFooter, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger, Field, Input, NativeSelect, ProgressBar, cn,
} from "@aayama/ui";
import {
  ApiError, ErrorState, LinkedItemsPanel, LoadingRows, KiriEmpty, toast, usePermission, type WorkspaceInfo,
} from "@aayama/sdk";
import { clientCheck, docsApi, humanSize, isImage, isPdf, uploadFile, type Doc, type Folder } from "./api";

export interface BrowserProps {
  ws: WorkspaceInfo;
  projectId: string | null;
  folderId: string | null;
  onFolderChange: (id: string | null) => void;
  docId: string | null;
  onDocChange: (id: string | null) => void;
}

interface UploadItem { key: string; name: string; progress: number; state: "uploading" | "done" | "error"; error?: string; abort: AbortController }

type View = "list" | "grid";
const VIEW_KEY = "aayama.documents.view";

function readView(): View {
  try { return window.localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list"; } catch { return "list"; }
}

function errMsg(e: unknown, fallback: string) {
  return e instanceof ApiError ? e.message : e instanceof Error ? e.message : fallback;
}

function FileGlyph({ mime, className }: { mime: string; className?: string }) {
  const C = isImage(mime) ? ImageIcon : FileText;
  return <C className={cn("size-4 shrink-0 text-[var(--muted)]", className)} aria-hidden />;
}

// ------------------------------------------------------------------ folder tree
function FolderTree({ folders, current, onPick }: { folders: Folder[]; current: string | null; onPick: (id: string | null) => void }) {
  const children = React.useMemo(() => {
    const m = new Map<string | null, Folder[]>();
    for (const f of folders) m.set(f.parent_id, [...(m.get(f.parent_id) ?? []), f]);
    return m;
  }, [folders]);
  const render = (parent: string | null, depth: number): React.ReactNode => {
    const list = children.get(parent) ?? [];
    if (!list.length) return null;
    return (
      <ul role={depth === 0 ? "tree" : "group"} aria-label={depth === 0 ? "Folders" : undefined} className="grid gap-0.5">
        {list.map((f) => (
          <li key={f.id} role="treeitem" aria-selected={current === f.id}>
            <button type="button" onClick={() => onPick(f.id)} style={{ paddingLeft: 8 + depth * 14 }}
              className={cn("flex w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left text-sm hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                current === f.id && "bg-[var(--accent-soft)] text-[var(--accent-strong)]")}>
              <FolderIcon className="size-4 shrink-0" aria-hidden /><span className="min-w-0 truncate" title={f.name}>{f.name}</span>
            </button>
            {render(f.id, depth + 1)}
          </li>
        ))}
      </ul>
    );
  };
  return (
    <nav aria-label="Folder tree" className="grid gap-1">
      <button type="button" onClick={() => onPick(null)}
        className={cn("flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          current === null && "bg-[var(--accent-soft)] text-[var(--accent-strong)]")}>
        <FolderIcon className="size-4 shrink-0" aria-hidden /> All files
      </button>
      {render(null, 0)}
    </nav>
  );
}

function pathTo(folders: Folder[], id: string | null): Folder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: Folder[] = [];
  let cur = id ? byId.get(id) : undefined;
  while (cur && out.length < 100) { out.unshift(cur); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined; }
  return out;
}

function descendantsOf(folders: Folder[], id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

// ------------------------------------------------------------------ dialogs
function NameDialog({ open, title, initial, label, onSubmit, onClose, pending }: {
  open: boolean; title: string; initial: string; label: string; pending: boolean; onSubmit: (name: string) => void; onClose: () => void;
}) {
  const [name, setName] = React.useState(initial);
  React.useEffect(() => { if (open) setName(initial); }, [open, initial]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title}>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSubmit(name.trim()); }}>
          <Field id="doc-name" label={label}><Input autoFocus required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={pending} disabled={!name.trim()}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MoveDialog({ open, folders, exclude, current, onSubmit, onClose, pending, what }: {
  open: boolean; folders: Folder[]; exclude: Set<string>; current: string | null; pending: boolean; what: string;
  onSubmit: (target: string | null) => void; onClose: () => void;
}) {
  const [target, setTarget] = React.useState<string>(current ?? "");
  React.useEffect(() => { if (open) setTarget(current ?? ""); }, [open, current]);
  const options = React.useMemo(() => {
    const out: { id: string; label: string }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const f of folders.filter((x) => x.parent_id === parent)) {
        if (exclude.has(f.id)) continue;
        out.push({ id: f.id, label: `${"  ".repeat(depth)}${f.name}` });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [folders, exclude]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Move ${what}`} description="Choose the folder to move it into.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); onSubmit(target || null); }}>
          <Field id="doc-move" label="Destination">
            <NativeSelect value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">All files (top level)</option>
              {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </NativeSelect>
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={pending} disabled={(target || null) === current}><FolderInput /> Move</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PreviewDialog({ ws, docId, onClose, canEdit }: { ws: WorkspaceInfo; docId: string | null; onClose: () => void; canEdit: boolean }) {
  const docQ = useQuery({ queryKey: ["workspace", ws.id, "documents", "doc", docId], queryFn: () => docsApi.get(ws.id, docId!), enabled: !!docId });
  const doc = docQ.data?.data;
  const previewable = !!doc && (isImage(doc.mime_type) || isPdf(doc.mime_type));
  // Signed URLs expire after 5 minutes: never cache them longer than that.
  const linkQ = useQuery({
    queryKey: ["workspace", ws.id, "documents", "inline", docId],
    queryFn: () => docsApi.link(ws.id, docId!, "inline"),
    enabled: !!doc && previewable, staleTime: 240_000, gcTime: 240_000,
  });
  const download = async () => {
    try { window.open((await docsApi.link(ws.id, docId!, "attachment")).url, "_blank", "noopener"); }
    catch (e) { toast.error(errMsg(e, "Couldn't create a download link")); }
  };
  return (
    <Dialog open={!!docId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={doc?.name ?? "Document"} description={doc ? `${humanSize(doc.size_bytes)} · uploaded ${formatDistanceToNow(new Date(doc.created_at), { addSuffix: true })}${doc.uploader_name ? ` by ${doc.uploader_name}` : ""}` : undefined}>
        {docQ.isLoading ? <LoadingRows rows={3} /> : docQ.error || !doc ? <ErrorState error={docQ.error} /> : (
          <div className="grid gap-4">
            <div className="grid min-h-48 place-items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-2)]">
              {!previewable ? (
                <div className="grid place-items-center gap-2 p-8 text-center text-sm text-[var(--muted)]">
                  <FileText className="size-10" aria-hidden /><p className="max-w-sm">No preview for this file type. Download it to open.</p>
                </div>
              ) : linkQ.isLoading ? <LoadingRows rows={2} /> : linkQ.error ? <ErrorState error={linkQ.error} retry={linkQ.refetch} /> :
                isImage(doc.mime_type) ? <img src={linkQ.data!.url} alt={doc.name} className="max-h-[60vh] w-auto object-contain" /> :
                  <iframe src={linkQ.data!.url} title={`Preview of ${doc.name}`} className="h-[60vh] w-full bg-white" />}
            </div>
            <div className="flex justify-end"><Button onClick={download}><Download /> Download</Button></div>
            <LinkedItemsPanel workspace={ws} entity={{ type: "document", id: doc.id }} canEdit={canEdit} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ main browser
export function DocumentsBrowser({ ws, projectId, folderId, onFolderChange, docId, onDocChange }: BrowserProps) {
  const qc = useQueryClient();
  const canCreate = usePermission("document.create", { projectId });
  const canUpdate = usePermission("document.update", { projectId });
  const canDelete = usePermission("document.delete", { projectId });
  const [view, setView] = React.useState<View>("list");
  React.useEffect(() => setView(readView()), []);
  const changeView = (v: View) => { setView(v); try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* storage unavailable */ } };
  const [q, setQ] = React.useState("");
  const [dragging, setDragging] = React.useState(false);
  const [uploads, setUploads] = React.useState<UploadItem[]>([]);
  const [dialog, setDialog] = React.useState<null | { kind: "new-folder" } | { kind: "rename-folder"; folder: Folder } | { kind: "rename-doc"; doc: Doc }
    | { kind: "move-folder"; folder: Folder } | { kind: "move-doc"; doc: Doc }>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const baseKey = ["workspace", ws.id, "documents"] as const;

  const foldersQ = useQuery({ queryKey: [...baseKey, "folders", projectId], queryFn: () => docsApi.folders(ws.id, projectId) });
  const folders = React.useMemo(() => foldersQ.data ?? [], [foldersQ.data]);
  const search = q.trim();
  const docsQ = useInfiniteQuery({
    queryKey: [...baseKey, "list", { projectId, folderId, q: search }],
    queryFn: ({ pageParam }) => docsApi.list(ws.id, { projectId, folderId, q: search || undefined, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const docs = docsQ.data?.pages.flatMap((p) => p.items) ?? [];
  const subfolders = search ? [] : folders.filter((f) => f.parent_id === folderId);
  const crumbs = pathTo(folders, folderId);
  const refresh = () => qc.invalidateQueries({ queryKey: baseKey });
  // A folder id from the URL that no longer exists (or isn't visible) falls back to the top level.
  React.useEffect(() => {
    if (folderId && foldersQ.isSuccess && !folders.some((f) => f.id === folderId)) onFolderChange(null);
  }, [folderId, folders, foldersQ.isSuccess, onFolderChange]);

  const startUploads = (files: FileList | File[]) => {
    if (!canCreate) { toast.error("You don't have permission to upload here."); return; }
    for (const file of Array.from(files)) {
      const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`;
      const problem = clientCheck(file);
      const abort = new AbortController();
      setUploads((u) => [...u, { key, name: file.name, progress: 0, state: problem ? "error" : "uploading", error: problem ?? undefined, abort }]);
      if (problem) continue;
      const patch = (p: Partial<UploadItem>) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
      uploadFile(ws.id, file, { folderId, projectId }, (progress) => patch({ progress }), abort.signal)
        .then(() => { patch({ state: "done", progress: 100 }); refresh(); setTimeout(() => setUploads((u) => u.filter((x) => x.key !== key)), 2500); })
        .catch((e) => patch({ state: "error", error: e instanceof DOMException && e.name === "AbortError" ? "Cancelled" : errMsg(e, "Upload failed") }));
    }
  };

  const createFolder = useMutation({
    mutationFn: (name: string) => docsApi.createFolder(ws.id, { name, parent_id: folderId, project_id: folderId ? null : projectId }),
    onSuccess: () => { setDialog(null); refresh(); toast.success("Folder created"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't create the folder")),
  });
  const updateFolder = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { name?: string; parent_id?: string | null } }) => docsApi.updateFolder(ws.id, id, body),
    onSuccess: () => { setDialog(null); refresh(); },
    onError: (e) => toast.error(errMsg(e, "Couldn't update the folder")),
  });
  const deleteFolder = useMutation({
    mutationFn: (id: string) => docsApi.deleteFolder(ws.id, id),
    onSuccess: () => { refresh(); toast.success("Folder deleted"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't delete the folder")),
  });
  const updateDoc = useMutation({
    mutationFn: ({ doc, body }: { doc: Doc; body: { name?: string; folder_id?: string | null } }) => docsApi.update(ws.id, doc.id, body),
    onSuccess: () => { setDialog(null); refresh(); },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412 ? "Someone else changed this file. Reload and try again." : errMsg(e, "Couldn't update the file")),
  });
  const deleteDoc = useMutation({
    mutationFn: (id: string) => docsApi.remove(ws.id, id),
    onSuccess: () => { refresh(); toast.success("File deleted"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't delete the file")),
  });
  const download = async (d: Doc) => {
    try { window.open((await docsApi.link(ws.id, d.id, "attachment")).url, "_blank", "noopener"); }
    catch (e) { toast.error(errMsg(e, "Couldn't create a download link")); }
  };

  const docActions = (d: Doc) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${d.name}`}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onDocChange(d.id)}><Eye className="size-4" /> Preview</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => download(d)}><Download className="size-4" /> Download</DropdownMenuItem>
        {canUpdate && <DropdownMenuItem onSelect={() => setDialog({ kind: "rename-doc", doc: d })}><Pencil className="size-4" /> Rename</DropdownMenuItem>}
        {canUpdate && <DropdownMenuItem onSelect={() => setDialog({ kind: "move-doc", doc: d })}><FolderInput className="size-4" /> Move</DropdownMenuItem>}
        {canDelete && <><DropdownMenuSeparator /><DropdownMenuItem danger onSelect={() => confirm(`Delete ${d.name}?`) && deleteDoc.mutate(d.id)}><Trash2 className="size-4" /> Delete</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const folderActions = (f: Folder) => (canUpdate || canDelete) && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for folder ${f.name}`}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canUpdate && <DropdownMenuItem onSelect={() => setDialog({ kind: "rename-folder", folder: f })}><Pencil className="size-4" /> Rename</DropdownMenuItem>}
        {canUpdate && <DropdownMenuItem onSelect={() => setDialog({ kind: "move-folder", folder: f })}><FolderInput className="size-4" /> Move</DropdownMenuItem>}
        {canDelete && <><DropdownMenuSeparator /><DropdownMenuItem danger onSelect={() => confirm(`Delete folder ${f.name}? It must be empty.`) && deleteFolder.mutate(f.id)}><Trash2 className="size-4" /> Delete</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const loading = foldersQ.isLoading || docsQ.isLoading;
  const error = foldersQ.error || docsQ.error;
  const empty = !loading && !error && subfolders.length === 0 && docs.length === 0;

  return (
    <div className="grid gap-4 md:grid-cols-[14rem_minmax(0,1fr)]">
      <aside className="hidden md:block">
        <Card className="p-2">{foldersQ.isLoading ? <LoadingRows rows={4} /> : <FolderTree folders={folders} current={folderId} onPick={(id) => { setQ(""); onFolderChange(id); }} />}</Card>
      </aside>
      <section
        aria-label="Files"
        className={cn("relative grid min-w-0 content-start gap-3 rounded-[var(--radius-lg)]", dragging && "outline-dashed outline-2 outline-offset-4 outline-[var(--accent)]")}
        onDragOver={(e) => { if (canCreate && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) startUploads(e.dataTransfer.files); }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm">
            <button type="button" className="shrink-0 whitespace-nowrap rounded px-1 hover:underline" onClick={() => onFolderChange(null)}>All files</button>
            {crumbs.map((c) => (
              <React.Fragment key={c.id}>
                <ChevronRight className="size-3 shrink-0 text-[var(--muted)]" aria-hidden />
                <button type="button" title={c.name} className="min-w-0 max-w-48 truncate rounded px-1 hover:underline" aria-current={c.id === folderId ? "page" : undefined} onClick={() => onFolderChange(c.id)}>{c.name}</button>
              </React.Fragment>
            ))}
          </nav>
          <div className="relative min-w-0 flex-1 sm:flex-none">
            <label htmlFor="doc-search" className="sr-only">Search files</label>
            <Search className="pointer-events-none absolute left-2 top-2.5 size-4 text-[var(--muted)]" aria-hidden />
            <Input id="doc-search" className="w-full pl-8 sm:w-44" placeholder="Search files" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="flex shrink-0 rounded-md border border-[var(--border)]" role="group" aria-label="View">
            <Button variant="ghost" size="icon-sm" aria-pressed={view === "list"} aria-label="List view" onClick={() => changeView("list")} className={cn(view === "list" && "bg-[var(--surface-2)]")}><List /></Button>
            <Button variant="ghost" size="icon-sm" aria-pressed={view === "grid"} aria-label="Grid view" onClick={() => changeView("grid")} className={cn(view === "grid" && "bg-[var(--surface-2)]")}><LayoutGrid /></Button>
          </div>
          {canCreate && <Button variant="secondary" onClick={() => setDialog({ kind: "new-folder" })}><FolderPlus /> Folder</Button>}
          {canCreate && <Button onClick={() => fileInput.current?.click()}><Upload /> Upload</Button>}
          <input ref={fileInput} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden
            onChange={(e) => { if (e.target.files?.length) startUploads(e.target.files); e.target.value = ""; }} />
        </div>

        {canCreate && (
          <p className="rounded-md border border-dashed border-[var(--border)] px-3 py-2 text-xs text-[var(--muted)]">
            Drag files here to upload{crumbs.length ? ` to ${crumbs.at(-1)!.name}` : ""}. Up to 25 MB each — images, PDFs, documents, spreadsheets, audio and video.
          </p>
        )}

        {uploads.length > 0 && (
          <Card className="grid gap-2 p-3" aria-live="polite" aria-label="Uploads">
            {uploads.map((u) => (
              <div key={u.key} className="grid gap-1">
                <div className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate" title={u.name}>{u.name}</span>
                  <span title={u.state === "error" ? u.error : undefined} className={cn("max-w-[50%] truncate text-xs tabular-nums", u.state === "error" ? "text-[var(--danger)]" : "text-[var(--muted)]")}>
                    {u.state === "error" ? u.error : u.state === "done" ? "Uploaded" : `${u.progress}%`}
                  </span>
                  {u.state === "uploading" ? (
                    <Button variant="ghost" size="icon-sm" aria-label={`Cancel upload of ${u.name}`} onClick={() => u.abort.abort()}><X /></Button>
                  ) : u.state === "error" ? (
                    <Button variant="ghost" size="icon-sm" aria-label={`Dismiss ${u.name}`} onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))}><X /></Button>
                  ) : null}
                </div>
                {u.state !== "error" && <ProgressBar value={u.progress} label={`Uploading ${u.name}`} />}
              </div>
            ))}
          </Card>
        )}

        {loading ? <LoadingRows rows={6} /> : error ? <ErrorState error={error} retry={() => { foldersQ.refetch(); docsQ.refetch(); }} /> : empty ? (
          search ? <KiriEmpty title="No files match" description={`Nothing called “${search}” here.`} icon="search" /> : (
            <KiriEmpty title={folderId ? "This folder is empty" : "No files yet"} icon="file-text"
              description={canCreate ? "Drop files here or use Upload. Files are private to people who can see this workspace or project." : "Files appear here once someone uploads them."}
              action={canCreate ? <Button onClick={() => fileInput.current?.click()}><Upload /> Upload files</Button> : undefined} />
          )
        ) : view === "list" ? (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[20rem] text-sm">
              <thead className="text-left text-xs text-[var(--muted)]">
                <tr className="border-b border-[var(--border)]">
                  <th scope="col" className="px-3 py-2 font-medium">Name</th>
                  <th scope="col" className="hidden w-24 px-3 py-2 font-medium sm:table-cell">Size</th>
                  <th scope="col" className="hidden w-64 px-3 py-2 font-medium md:table-cell">Uploaded</th>
                  <th scope="col" className="w-10 px-3 py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {subfolders.map((f) => (
                  <tr key={f.id} className="hover:bg-[var(--surface-2)]">
                    <td className="max-w-0 px-3 py-2"><button type="button" title={f.name} className="flex max-w-full items-center gap-2 text-left font-medium hover:underline" onClick={() => onFolderChange(f.id)}><FolderIcon className="size-4 shrink-0 text-[var(--accent)]" aria-hidden /><span className="truncate">{f.name}</span></button></td>
                    <td className="hidden px-3 py-2 text-[var(--muted)] sm:table-cell">—</td>
                    <td className="hidden px-3 py-2 text-[var(--muted)] md:table-cell">—</td>
                    <td className="px-3 py-1">{folderActions(f)}</td>
                  </tr>
                ))}
                {docs.map((d) => (
                  <tr key={d.id} className="hover:bg-[var(--surface-2)]">
                    <td className="max-w-0 px-3 py-2"><button type="button" className="flex max-w-full items-center gap-2 text-left hover:underline" onClick={() => onDocChange(d.id)}><FileGlyph mime={d.mime_type} /><span className="truncate" title={d.name}>{d.name}</span></button></td>
                    <td className="hidden whitespace-nowrap px-3 py-2 tabular-nums text-[var(--muted)] sm:table-cell">{humanSize(d.size_bytes)}</td>
                    <td className="hidden max-w-64 truncate whitespace-nowrap px-3 py-2 text-[var(--muted)] md:table-cell" title={d.uploader_name ?? undefined}>{formatDistanceToNow(new Date(d.created_at), { addSuffix: true })}{d.uploader_name ? ` · ${d.uploader_name}` : ""}</td>
                    <td className="px-3 py-1">{docActions(d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <ul className="grid auto-rows-fr grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {subfolders.map((f) => (
              <li key={f.id}>
                <Card interactive className="flex h-full items-center gap-2 p-3">
                  <button type="button" title={f.name} className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium hover:underline" onClick={() => onFolderChange(f.id)}>
                    <FolderIcon className="size-5 shrink-0 text-[var(--accent)]" aria-hidden /><span className="truncate">{f.name}</span>
                  </button>
                  {folderActions(f)}
                </Card>
              </li>
            ))}
            {docs.map((d) => (
              <li key={d.id}>
                <Card interactive className="grid h-full content-start gap-2 p-3">
                  <button type="button" onClick={() => onDocChange(d.id)} aria-label={`Preview ${d.name}`}
                    className="grid h-24 place-items-center rounded-md bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    <FileGlyph mime={d.mime_type} className="size-8" />
                  </button>
                  <div className="flex items-center gap-1">
                    <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium" title={d.name}>{d.name}</p><p className="text-xs tabular-nums text-[var(--muted)]">{humanSize(d.size_bytes)}</p></div>
                    {docActions(d)}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
        {docsQ.hasNextPage && <div className="text-center"><Button variant="ghost" size="sm" loading={docsQ.isFetchingNextPage} onClick={() => docsQ.fetchNextPage()}>Load more</Button></div>}
      </section>

      <NameDialog open={dialog?.kind === "new-folder"} title="New folder" label="Folder name" initial="" pending={createFolder.isPending}
        onClose={() => setDialog(null)} onSubmit={(name) => createFolder.mutate(name)} />
      <NameDialog open={dialog?.kind === "rename-folder"} title="Rename folder" label="Folder name"
        initial={dialog?.kind === "rename-folder" ? dialog.folder.name : ""} pending={updateFolder.isPending} onClose={() => setDialog(null)}
        onSubmit={(name) => dialog?.kind === "rename-folder" && updateFolder.mutate({ id: dialog.folder.id, body: { name } })} />
      <NameDialog open={dialog?.kind === "rename-doc"} title="Rename file" label="File name"
        initial={dialog?.kind === "rename-doc" ? dialog.doc.name : ""} pending={updateDoc.isPending} onClose={() => setDialog(null)}
        onSubmit={(name) => dialog?.kind === "rename-doc" && updateDoc.mutate({ doc: dialog.doc, body: { name } })} />
      <MoveDialog open={dialog?.kind === "move-folder"} what="folder" folders={folders} pending={updateFolder.isPending}
        exclude={dialog?.kind === "move-folder" ? descendantsOf(folders, dialog.folder.id) : new Set()}
        current={dialog?.kind === "move-folder" ? dialog.folder.parent_id : null} onClose={() => setDialog(null)}
        onSubmit={(target) => dialog?.kind === "move-folder" && updateFolder.mutate({ id: dialog.folder.id, body: { parent_id: target } })} />
      <MoveDialog open={dialog?.kind === "move-doc"} what="file" folders={folders} exclude={new Set()} pending={updateDoc.isPending}
        current={dialog?.kind === "move-doc" ? dialog.doc.folder_id : null} onClose={() => setDialog(null)}
        onSubmit={(target) => dialog?.kind === "move-doc" && updateDoc.mutate({ doc: dialog.doc, body: { folder_id: target } })} />
      <PreviewDialog ws={ws} docId={docId} onClose={() => onDocChange(null)} canEdit={canUpdate} />
    </div>
  );
}
