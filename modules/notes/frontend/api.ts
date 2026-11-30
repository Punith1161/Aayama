import type { JSONContent } from "@tiptap/react";
import { api, newIdempotencyKey } from "@aayama/sdk";

export interface NoteSummary {
  id: string;
  workspace_id: string;
  project_id: string | null;
  title: string;
  slug: string;
  excerpt: string;
  tags: string[];
  is_favourite: boolean;
  created_by: string;
  updated_by: string | null;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface Note extends NoteSummary {
  content: JSONContent;
  redirected: boolean;
}

export interface NotePatch {
  title?: string;
  content?: JSONContent;
  slug?: string;
  tags?: string[];
  project_id?: string | null;
}

export interface NoteFilters { q?: string; tag?: string; project_id?: string; favourites?: boolean; limit?: number }

const base = (ws: string) => `/workspaces/${ws}/notes`;

export const notesApi = {
  list: (ws: string, f: NoteFilters, cursor?: string) =>
    api.get<{ items: NoteSummary[]; next_cursor: string | null }>(base(ws), { query: { ...f, favourites: f.favourites || undefined, cursor } }),
  tags: (ws: string) => api.get<{ tag: string; count: number }[]>(`${base(ws)}/tags`),
  bySlug: (ws: string, slug: string) => api.raw<Note>("GET", `${base(ws)}/by-slug/${encodeURIComponent(slug)}`),
  create: (ws: string, body: { title?: string; content?: JSONContent; project_id?: string | null; tags?: string[] }, idem: string = newIdempotencyKey()) =>
    api.post<Note>(base(ws), body, { idempotencyKey: idem }),
  update: (ws: string, id: string, body: NotePatch, etag: string | null) => api.raw<Note>("PATCH", `${base(ws)}/${id}`, { body, etag }),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/${id}`),
  favourite: (ws: string, id: string, on: boolean) =>
    on ? api.put(`${base(ws)}/${id}/favourite`) : api.del(`${base(ws)}/${id}/favourite`),
};

export const noteKeys = {
  all: (ws: string) => ["workspace", ws, "notes"] as const,
  list: (ws: string, f: NoteFilters) => ["workspace", ws, "notes", "list", f] as const,
  slug: (ws: string, slug: string) => ["workspace", ws, "notes", "slug", slug] as const,
  tags: (ws: string) => ["workspace", ws, "notes", "tags"] as const,
};

/** Plain text → TipTap doc (quick capture). */
export function docFromText(text: string): JSONContent {
  return {
    type: "doc",
    content: text.split(/\r?\n/).map((line) => line.trim() ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" }),
  };
}

export const displayTitle = (t: string) => t.trim() || "Untitled";
