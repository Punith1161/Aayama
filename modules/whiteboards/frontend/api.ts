import { api } from "@aayama/sdk";

export interface BoardSummary {
  id: string;
  workspace_id: string;
  project_id: string | null;
  title: string;
  revision: number;
  thumbnail_svg: string | null;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}
export interface Board extends BoardSummary { snapshot: Record<string, unknown> }

const base = (ws: string) => `/workspaces/${ws}/whiteboards`;

export const boardsApi = {
  list: (ws: string, q: { project_id?: string; q?: string; cursor?: string; limit?: number } = {}) =>
    api.get<{ items: BoardSummary[]; next_cursor: string | null }>(base(ws), { query: q }),
  get: async (ws: string, id: string) => {
    const r = await api.raw<Board>("GET", `${base(ws)}/${id}`);
    return { board: r.data, etag: r.etag };
  },
  create: (ws: string, body: { title: string; project_id?: string | null }, idempotencyKey: string) =>
    api.post<Board>(base(ws), body, { idempotencyKey }),
  rename: (ws: string, id: string, title: string) => api.patch<Board>(`${base(ws)}/${id}`, { title }),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/${id}`),
  saveSnapshot: async (ws: string, id: string, etag: string, snapshot: unknown, thumbnail_svg?: string | null) => {
    const r = await api.raw<{ revision: number }>("PUT", `${base(ws)}/${id}/snapshot`, {
      etag, body: thumbnail_svg === undefined ? { snapshot } : { snapshot, thumbnail_svg },
    });
    return { revision: r.data.revision, etag: r.etag ?? `"${r.data.revision}"` };
  },
};

export function svgDataUrl(svg: string) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
