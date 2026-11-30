import { api } from "@aayama/sdk";

export interface OneDriveFolderRef { path: string; web_url: string | null }
export interface OneDriveStatus { connected: boolean; account: string | null; message: string | null; folder: OneDriveFolderRef | null }
export interface DriveItem {
  id: string;
  name: string;
  kind: "folder" | "file";
  size: number | null;
  mime_type: string | null;
  child_count: number | null;
  modified_at: string | null;
  modified_by: string | null;
  web_url: string | null;
}
export interface Crumb { id: string; name: string }
export interface DriveListing { folder: Crumb; breadcrumbs: Crumb[]; items: DriveItem[]; root: OneDriveFolderRef }
export interface DriveLink { url: string; kind: "image" | "embed" | "download" | "none" }
interface UploadSession { upload_url: string; expires_at: string | null; chunk_size: number }

const base = (ws: string, projectId: string) => `/workspaces/${ws}/documents/onedrive/projects/${projectId}`;

export const driveApi = {
  status: (ws: string, p: string) => api.get<OneDriveStatus>(`${base(ws, p)}/status`),
  list: (ws: string, p: string, folderId: string | null) =>
    api.get<DriveListing>(`${base(ws, p)}/items`, { query: { folder_id: folderId ?? undefined } }),
  createFolder: (ws: string, p: string, name: string, parentId: string | null) =>
    api.post<DriveItem>(`${base(ws, p)}/folders`, { name, parent_id: parentId }),
  rename: (ws: string, p: string, id: string, name: string) => api.patch<DriveItem>(`${base(ws, p)}/items/${encodeURIComponent(id)}`, { name }),
  remove: (ws: string, p: string, id: string) => api.del(`${base(ws, p)}/items/${encodeURIComponent(id)}`),
  download: (ws: string, p: string, id: string) => api.get<DriveLink>(`${base(ws, p)}/items/${encodeURIComponent(id)}/download`),
  preview: (ws: string, p: string, id: string) => api.get<DriveLink>(`${base(ws, p)}/items/${encodeURIComponent(id)}/preview`),
  relink: (ws: string, p: string) => api.post<OneDriveFolderRef>(`${base(ws, p)}/relink`),
};

/** PUT one byte range to a OneDrive upload session (pre-authenticated URL: no Authorization header). */
function putRange(url: string, blob: Blob, start: number, total: number, onProgress: (loaded: number) => void,
  signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Range", `bytes ${start}-${start + blob.size - 1}/${total}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Network error while uploading"));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(blob);
  });
}

async function sendToSession(session: UploadSession, file: File, onProgress: (pct: number) => void, signal?: AbortSignal) {
  const total = file.size;
  const chunk = Math.max(320 * 1024, session.chunk_size);
  for (let start = 0; start < total; start += chunk) {
    const part = file.slice(start, Math.min(start + chunk, total));
    await putRange(session.upload_url, part, start, total, (loaded) => onProgress(Math.round(((start + loaded) / total) * 100)), signal);
  }
  onProgress(100);
}

/** New file: the API opens an upload session inside the (verified) target folder, the browser sends the bytes. */
export async function uploadToDrive(ws: string, projectId: string, file: File, parentId: string | null,
  onProgress: (pct: number) => void, signal?: AbortSignal) {
  const session = await api.post<UploadSession>(`${base(ws, projectId)}/uploads`, {
    name: file.name, mime_type: file.type || "application/octet-stream", size_bytes: file.size, parent_id: parentId,
  }, { signal });
  await sendToSession(session, file, onProgress, signal);
}

/** Replace the content of an existing file (keeps its id, sharing and version history in OneDrive). */
export async function replaceInDrive(ws: string, projectId: string, itemId: string, file: File,
  onProgress: (pct: number) => void, signal?: AbortSignal) {
  const session = await api.post<UploadSession>(`${base(ws, projectId)}/items/${encodeURIComponent(itemId)}/content`, {
    mime_type: file.type || "application/octet-stream", size_bytes: file.size,
  }, { signal });
  await sendToSession(session, file, onProgress, signal);
}
