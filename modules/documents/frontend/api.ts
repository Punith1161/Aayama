import { api, newIdempotencyKey } from "@aayama/sdk";

export interface Folder {
  id: string;
  workspace_id: string;
  project_id: string | null;
  parent_id: string | null;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface Doc {
  id: string;
  workspace_id: string;
  project_id: string | null;
  folder_id: string | null;
  name: string;
  mime_type: string;
  size_bytes: number;
  status: "pending" | "ready" | "failed";
  scan_status: "pending" | "clean" | "infected" | "skipped";
  uploaded_by: string;
  uploader_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocPage { items: Doc[]; next_cursor: string | null }
interface UploadTicket { document: Doc; upload: { url: string; token: string | null; path: string; expires_in: number } }

/** Mirrors the server allow-list (core storage strategy). The server is the source of truth. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED = ["image/", "application/pdf", "text/", "application/vnd.openxmlformats", "application/msword",
  "application/vnd.ms-excel", "application/zip", "audio/", "video/"];

export function clientCheck(file: File): string | null {
  if (file.size <= 0) return "This file is empty.";
  if (file.size > MAX_UPLOAD_BYTES) return "Files must be 25 MB or smaller.";
  const type = file.type || "application/octet-stream";
  if (!ALLOWED.some((p) => type.startsWith(p))) return `${type} files can't be uploaded.`;
  return null;
}

export const docsApi = {
  folders: (ws: string, projectId?: string | null) =>
    api.get<Folder[]>(`/workspaces/${ws}/documents/folders`, { query: { project_id: projectId ?? undefined } }),
  createFolder: (ws: string, body: { name: string; parent_id: string | null; project_id: string | null }) =>
    api.post<Folder>(`/workspaces/${ws}/documents/folders`, body, { idempotencyKey: newIdempotencyKey() }),
  updateFolder: (ws: string, id: string, body: { name?: string; parent_id?: string | null }) =>
    api.patch<Folder>(`/workspaces/${ws}/documents/folders/${id}`, body),
  deleteFolder: (ws: string, id: string) => api.del(`/workspaces/${ws}/documents/folders/${id}`),
  list: (ws: string, p: { projectId?: string | null; folderId?: string | null; q?: string; cursor?: string }) =>
    api.get<DocPage>(`/workspaces/${ws}/documents`, {
      query: { project_id: p.projectId ?? undefined, folder_id: p.q ? undefined : p.folderId ?? undefined, q: p.q, cursor: p.cursor, limit: 60 },
    }),
  recent: (ws: string, limit = 8) => api.get<Doc[]>(`/workspaces/${ws}/documents/recent`, { query: { limit } }),
  get: (ws: string, id: string) => api.raw<Doc>("GET", `/workspaces/${ws}/documents/${id}`),
  update: (ws: string, id: string, body: { name?: string; folder_id?: string | null }, etag?: string | null) =>
    api.raw<Doc>("PATCH", `/workspaces/${ws}/documents/${id}`, { body, etag }),
  remove: (ws: string, id: string) => api.del(`/workspaces/${ws}/documents/${id}`),
  link: (ws: string, id: string, disposition: "inline" | "attachment") =>
    api.get<{ url: string; expires_in: number }>(`/workspaces/${ws}/documents/${id}/download`, { query: { disposition } }),
};

/** PUT the file to the signed URL with real progress (fetch has no upload progress). */
function putWithProgress(url: string, file: File, onProgress: (pct: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    // Supabase signed upload URLs accept the raw file as the body with its content type.
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Network error while uploading"));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}

/** Three steps: ask for a signed URL (creates a pending row) → PUT bytes → mark complete. */
export async function uploadFile(ws: string, file: File, target: { folderId: string | null; projectId: string | null },
  onProgress: (pct: number) => void, signal?: AbortSignal): Promise<Doc> {
  const ticket = await api.post<UploadTicket>(`/workspaces/${ws}/documents/uploads`, {
    name: file.name, mime_type: file.type || "application/octet-stream", size_bytes: file.size,
    folder_id: target.folderId, project_id: target.folderId ? null : target.projectId,
  }, { idempotencyKey: newIdempotencyKey(), signal });
  if (ticket.upload.url.startsWith("memory://")) {
    onProgress(100); // local dev without Supabase Storage: nothing to send
  } else {
    await putWithProgress(ticket.upload.url, file, onProgress, signal);
  }
  return api.post<Doc>(`/workspaces/${ws}/documents/${ticket.document.id}/complete`, undefined, { signal });
}

export function humanSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export const isImage = (m: string) => m.startsWith("image/");
export const isPdf = (m: string) => m === "application/pdf";
