"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import {
  ChevronRight, Cloud, Download, ExternalLink, Eye, File as FileIcon, FileText, Folder as FolderIcon, FolderPlus,
  Image as ImageIcon, MoreHorizontal, Pencil, RefreshCw, Trash2, Upload, X,
} from "lucide-react";
import {
  Button, Card, Dialog, DialogContent, DialogFooter, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger, Field, Input, ProgressBar, cn,
} from "@aayama/ui";
import { ApiError, ErrorState, LoadingRows, KiriEmpty, toast, usePermission, type WorkspaceInfo } from "@aayama/sdk";
import { clientCheck, humanSize } from "./api";
import { driveApi, replaceInDrive, uploadToDrive, type DriveItem, type OneDriveStatus } from "./onedrive-api";

interface UploadItem { key: string; name: string; progress: number; state: "uploading" | "done" | "error"; error?: string; abort: AbortController }

function errMsg(e: unknown, fallback: string) {
  return e instanceof ApiError ? e.message : e instanceof Error ? e.message : fallback;
}

function ItemGlyph({ item, className }: { item: DriveItem; className?: string }) {
  if (item.kind === "folder") return <FolderIcon className={cn("size-4 shrink-0 text-[var(--accent)]", className)} aria-hidden />;
  const mime = item.mime_type ?? "";
  const C = mime.startsWith("image/") ? ImageIcon : mime === "application/pdf" || mime.startsWith("text/") ? FileText : FileIcon;
  return <C className={cn("size-4 shrink-0 text-[var(--muted)]", className)} aria-hidden />;
}

function NameDialog({ open, title, initial, onSubmit, onClose, pending }: {
  open: boolean; title: string; initial: string; pending: boolean; onSubmit: (name: string) => void; onClose: () => void;
}) {
  const [name, setName] = React.useState(initial);
  React.useEffect(() => { if (open) setName(initial); }, [open, initial]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title}>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSubmit(name.trim()); }}>
          <Field id="od-name" label="Name"><Input autoFocus required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={pending} disabled={!name.trim()}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PreviewDialog({ ws, projectId, item, onClose, onDownload }: {
  ws: WorkspaceInfo; projectId: string; item: DriveItem | null; onClose: () => void; onDownload: (i: DriveItem) => void;
}) {
  // Graph download/preview URLs are short-lived: don't keep them around.
  const q = useQuery({
    queryKey: ["workspace", ws.id, "documents", "onedrive", projectId, "preview", item?.id],
    queryFn: () => driveApi.preview(ws.id, projectId, item!.id), enabled: !!item, staleTime: 30_000, gcTime: 30_000,
  });
  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={item?.name ?? "File"}
        description={item ? [item.size != null ? humanSize(item.size) : null, item.modified_at ? `modified ${formatDistanceToNow(new Date(item.modified_at), { addSuffix: true })}` : null, item.modified_by ? `by ${item.modified_by}` : null].filter(Boolean).join(" · ") : undefined}>
        <div className="grid gap-4">
          <div className="grid min-h-48 place-items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-2)]">
            {q.isLoading ? <LoadingRows rows={2} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> :
              q.data?.kind === "image" ? <img src={q.data.url} alt={item?.name ?? ""} className="max-h-[60vh] w-auto object-contain" /> :
                q.data?.kind === "embed" ? <iframe src={q.data.url} title={`Preview of ${item?.name}`} className="h-[60vh] w-full bg-[var(--surface)]" /> : (
                  <div className="grid place-items-center gap-2 p-8 text-center text-sm text-[var(--muted)]">
                    <FileText className="size-10" aria-hidden /><p className="max-w-sm">No preview for this file type. Download it or open it in OneDrive.</p>
                  </div>
                )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {item?.web_url && <Button variant="secondary" asChild><a href={item.web_url} target="_blank" rel="noopener noreferrer"><ExternalLink /> Open in OneDrive</a></Button>}
            {item && <Button onClick={() => onDownload(item)}><Download /> Download</Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Project files stored in the project's OneDrive folder (/Aayama/<workspace>/<project>). */
export function OneDriveBrowser({ ws, projectId, status }: { ws: WorkspaceInfo; projectId: string; status: OneDriveStatus }) {
  const qc = useQueryClient();
  const canCreate = usePermission("document.create", { projectId });
  const canUpdate = usePermission("document.update", { projectId });
  const canDelete = usePermission("document.delete", { projectId });
  const [folderId, setFolderId] = React.useState<string | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const [uploads, setUploads] = React.useState<UploadItem[]>([]);
  const [dialog, setDialog] = React.useState<null | { kind: "new-folder" } | { kind: "rename"; item: DriveItem } | { kind: "delete"; item: DriveItem }>(null);
  const [preview, setPreview] = React.useState<DriveItem | null>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const replaceInput = React.useRef<HTMLInputElement>(null);
  const replaceTarget = React.useRef<DriveItem | null>(null);
  const baseKey = ["workspace", ws.id, "documents", "onedrive", projectId] as const;

  const listQ = useQuery({ queryKey: [...baseKey, "list", folderId], queryFn: () => driveApi.list(ws.id, projectId, folderId) });
  const refresh = () => qc.invalidateQueries({ queryKey: baseKey });
  const listing = listQ.data;
  const current = folderId ?? listing?.folder.id ?? null;

  const track = (file: File, run: (onProgress: (p: number) => void, signal: AbortSignal) => Promise<void>, doneMsg?: string) => {
    const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`;
    const problem = clientCheck(file);
    const abort = new AbortController();
    setUploads((u) => [...u, { key, name: file.name, progress: 0, state: problem ? "error" : "uploading", error: problem ?? undefined, abort }]);
    if (problem) return;
    const patch = (p: Partial<UploadItem>) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
    run((progress) => patch({ progress }), abort.signal)
      .then(() => {
        patch({ state: "done", progress: 100 }); refresh();
        if (doneMsg) toast.success(doneMsg);
        setTimeout(() => setUploads((u) => u.filter((x) => x.key !== key)), 2500);
      })
      .catch((e) => patch({ state: "error", error: e instanceof DOMException && e.name === "AbortError" ? "Cancelled" : errMsg(e, "Upload failed") }));
  };
  const startUploads = (files: FileList | File[]) => {
    if (!canCreate) { toast.error("You don't have permission to upload here."); return; }
    for (const file of Array.from(files)) track(file, (p, s) => uploadToDrive(ws.id, projectId, file, current, p, s));
  };
  const startReplace = (item: DriveItem, file: File) =>
    track(file, (p, s) => replaceInDrive(ws.id, projectId, item.id, file, p, s), `Replaced ${item.name}`);

  const createFolder = useMutation({
    mutationFn: (name: string) => driveApi.createFolder(ws.id, projectId, name, current),
    onSuccess: () => { setDialog(null); refresh(); toast.success("Folder created"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't create the folder")),
  });
  const rename = useMutation({
    mutationFn: ({ item, name }: { item: DriveItem; name: string }) => driveApi.rename(ws.id, projectId, item.id, name),
    onSuccess: () => { setDialog(null); refresh(); },
    onError: (e) => toast.error(errMsg(e, "Couldn't rename")),
  });
  const remove = useMutation({
    mutationFn: (item: DriveItem) => driveApi.remove(ws.id, projectId, item.id),
    onSuccess: (_d, item) => { setDialog(null); refresh(); toast.success(`${item.name} moved to the OneDrive recycle bin`); },
    onError: (e) => toast.error(errMsg(e, "Couldn't delete")),
  });
  const relink = useMutation({
    mutationFn: () => driveApi.relink(ws.id, projectId),
    onSuccess: () => { setFolderId(null); refresh(); toast.success("Project folder linked again"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't link the project folder")),
  });
  const download = async (item: DriveItem) => {
    try { window.open((await driveApi.download(ws.id, projectId, item.id)).url, "_blank", "noopener"); }
    catch (e) { toast.error(errMsg(e, "Couldn't create a download link")); }
  };
  const open = (item: DriveItem) => (item.kind === "folder" ? setFolderId(item.id) : setPreview(item));

  const actions = (item: DriveItem) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${item.name}`}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {item.kind === "file" && <DropdownMenuItem onSelect={() => setPreview(item)}><Eye className="size-4" /> Preview</DropdownMenuItem>}
        {item.kind === "file" && <DropdownMenuItem onSelect={() => download(item)}><Download className="size-4" /> Download</DropdownMenuItem>}
        {item.web_url && <DropdownMenuItem onSelect={() => window.open(item.web_url!, "_blank", "noopener")}><ExternalLink className="size-4" /> Open in OneDrive</DropdownMenuItem>}
        {canUpdate && item.kind === "file" && (
          <DropdownMenuItem onSelect={() => { replaceTarget.current = item; replaceInput.current?.click(); }}><RefreshCw className="size-4" /> Replace…</DropdownMenuItem>
        )}
        {canUpdate && <DropdownMenuItem onSelect={() => setDialog({ kind: "rename", item })}><Pencil className="size-4" /> Rename</DropdownMenuItem>}
        {canDelete && <><DropdownMenuSeparator /><DropdownMenuItem danger onSelect={() => setDialog({ kind: "delete", item })}><Trash2 className="size-4" /> Delete</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <section aria-label="Project files in OneDrive"
      className={cn("relative grid min-w-0 content-start gap-3 rounded-[var(--radius-lg)]", dragging && "outline-dashed outline-2 outline-offset-4 outline-[var(--accent)]")}
      onDragOver={(e) => { if (canCreate && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) startUploads(e.dataTransfer.files); }}>
      <div className="flex flex-wrap items-center gap-2">
        <Cloud className="size-4 shrink-0 text-[var(--accent)]" aria-hidden />
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm">
          {(listing?.breadcrumbs ?? []).map((c, i, all) => (
            <React.Fragment key={c.id}>
              {i > 0 && <ChevronRight className="size-3 shrink-0 text-[var(--muted)]" aria-hidden />}
              <button type="button" title={c.name} className="min-w-0 max-w-48 truncate rounded px-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                aria-current={i === all.length - 1 ? "page" : undefined} onClick={() => setFolderId(i === 0 ? null : c.id)}>{c.name}</button>
            </React.Fragment>
          ))}
        </nav>
        {listing?.root.web_url && (
          <Button variant="ghost" size="sm" asChild>
            <a href={listing.root.web_url} target="_blank" rel="noopener noreferrer"><ExternalLink /> Open in OneDrive</a>
          </Button>
        )}
        {canCreate && <Button variant="secondary" onClick={() => setDialog({ kind: "new-folder" })} disabled={!listing}><FolderPlus /> Folder</Button>}
        {canCreate && <Button onClick={() => fileInput.current?.click()} disabled={!listing}><Upload /> Upload</Button>}
        <input ref={fileInput} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden
          onChange={(e) => { if (e.target.files?.length) startUploads(e.target.files); e.target.value = ""; }} />
        <input ref={replaceInput} type="file" className="sr-only" tabIndex={-1} aria-hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f && replaceTarget.current) startReplace(replaceTarget.current, f); e.target.value = ""; }} />
      </div>
      <p className="text-xs text-[var(--muted)] [overflow-wrap:anywhere]">
        Stored in OneDrive{status.account ? ` (${status.account})` : ""} at <span className="font-mono">{listing?.root.path ?? status.folder?.path ?? "/Aayama"}</span>.
        {canCreate ? " Drag files here to upload, up to 25 MB each." : ""}
      </p>
      {status.message && <p role="status" className="rounded-md bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning)] [overflow-wrap:anywhere]">{status.message}</p>}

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

      {listQ.isLoading ? <LoadingRows rows={6} /> : listQ.error ? (
        <div className="grid gap-2">
          <ErrorState error={listQ.error} retry={() => listQ.refetch()} />
          {folderId && <div><Button variant="ghost" size="sm" onClick={() => setFolderId(null)}>Back to the project folder</Button></div>}
          {!folderId && canUpdate && <div><Button variant="ghost" size="sm" loading={relink.isPending} onClick={() => relink.mutate()}><RefreshCw /> Link the project folder again</Button></div>}
        </div>
      ) : !listing?.items.length ? (
        <KiriEmpty title={folderId ? "This folder is empty" : "No files yet"} icon="file-text"
          description={canCreate ? "Drop files here or use Upload. They are saved to this project's OneDrive folder." : "Files appear here once someone uploads them."}
          action={canCreate ? <Button onClick={() => fileInput.current?.click()}><Upload /> Upload files</Button> : undefined} />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[20rem] text-sm">
            <thead className="text-left text-xs text-[var(--muted)]">
              <tr className="border-b border-[var(--border)]">
                <th scope="col" className="px-3 py-2 font-medium">Name</th>
                <th scope="col" className="hidden w-24 px-3 py-2 font-medium sm:table-cell">Size</th>
                <th scope="col" className="hidden w-64 px-3 py-2 font-medium md:table-cell">Modified</th>
                <th scope="col" className="w-10 px-3 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {listing.items.map((item) => (
                <tr key={item.id} className="hover:bg-[var(--surface-2)]">
                  <td className="max-w-0 px-3 py-2">
                    <button type="button" onClick={() => open(item)}
                      className={cn("flex max-w-full items-center gap-2 text-left hover:underline", item.kind === "folder" && "font-medium")}>
                      <ItemGlyph item={item} /><span className="truncate" title={item.name}>{item.name}</span>
                    </button>
                  </td>
                  <td className="hidden whitespace-nowrap px-3 py-2 tabular-nums text-[var(--muted)] sm:table-cell">
                    {item.kind === "folder" ? (item.child_count != null ? `${item.child_count} item${item.child_count === 1 ? "" : "s"}` : "—") : item.size != null ? humanSize(item.size) : "—"}
                  </td>
                  <td className="hidden max-w-64 truncate whitespace-nowrap px-3 py-2 text-[var(--muted)] md:table-cell" title={item.modified_by ?? undefined}>
                    {item.modified_at ? formatDistanceToNow(new Date(item.modified_at), { addSuffix: true }) : "—"}{item.modified_by ? ` · ${item.modified_by}` : ""}
                  </td>
                  <td className="px-3 py-1">{actions(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <NameDialog open={dialog?.kind === "new-folder"} title="New folder" initial="" pending={createFolder.isPending}
        onClose={() => setDialog(null)} onSubmit={(name) => createFolder.mutate(name)} />
      <NameDialog open={dialog?.kind === "rename"} title="Rename" initial={dialog?.kind === "rename" ? dialog.item.name : ""}
        pending={rename.isPending} onClose={() => setDialog(null)}
        onSubmit={(name) => dialog?.kind === "rename" && rename.mutate({ item: dialog.item, name })} />
      <Dialog open={dialog?.kind === "delete"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent title={`Delete ${dialog?.kind === "delete" ? dialog.item.name : ""}?`}
          description={dialog?.kind === "delete" && dialog.item.kind === "folder" ? "The folder and everything in it moves to the OneDrive recycle bin." : "The file moves to the OneDrive recycle bin."}>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => dialog?.kind === "delete" && remove.mutate(dialog.item)}><Trash2 /> Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PreviewDialog ws={ws} projectId={projectId} item={preview} onClose={() => setPreview(null)} onDownload={download} />
    </section>
  );
}
