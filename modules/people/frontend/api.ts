import { api, newIdempotencyKey } from "@aayama/sdk";

export interface Person {
  id: string;
  workspace_id: string;
  full_name: string;
  email: string | null;
  phone: string;
  company: string;
  title: string;
  tags: string[];
  notes: string;
  avatar_url: string | null;
  linked_user_id: string | null;
  linked_user_name: string | null;
  created_at: string;
  updated_at: string;
}

export type PersonInput = Partial<Pick<Person, "full_name" | "email" | "phone" | "company" | "title" | "tags" | "notes" | "avatar_url" | "linked_user_id">>;
export interface ImportResult { created: number; ids: string[]; errors: { row: number; field: string; message: string }[] }

export const peopleApi = {
  list: (ws: string, p: { q?: string; tag?: string; cursor?: string }) =>
    api.get<{ items: Person[]; next_cursor: string | null }>(`/workspaces/${ws}/people`, { query: { ...p, limit: 60 } }),
  recent: (ws: string, limit = 8) => api.get<Person[]>(`/workspaces/${ws}/people/recent`, { query: { limit } }),
  tags: (ws: string) => api.get<{ tag: string; count: number }[]>(`/workspaces/${ws}/people/tags`),
  get: (ws: string, id: string) => api.raw<Person>("GET", `/workspaces/${ws}/people/${id}`),
  create: (ws: string, body: PersonInput, idem: string) => api.post<Person>(`/workspaces/${ws}/people`, body, { idempotencyKey: idem }),
  update: (ws: string, id: string, body: PersonInput, etag?: string | null) => api.raw<Person>("PATCH", `/workspaces/${ws}/people/${id}`, { body, etag }),
  remove: (ws: string, id: string) => api.del(`/workspaces/${ws}/people/${id}`),
  importRows: (ws: string, rows: Record<string, string>[]) =>
    api.post<ImportResult>(`/workspaces/${ws}/people/import`, { rows }, { idempotencyKey: newIdempotencyKey() }),
};

// ------------------------------------------------------------------ CSV (RFC 4180-ish, client-side)
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

const HEADER_ALIASES: Record<string, string> = {
  name: "full_name", "full name": "full_name", full_name: "full_name", fullname: "full_name",
  email: "email", "e-mail": "email", "email address": "email",
  phone: "phone", mobile: "phone", "phone number": "phone",
  company: "company", organisation: "company", organization: "company",
  title: "title", "job title": "title", role: "title",
  tags: "tags", labels: "tags", notes: "notes", note: "notes",
};

/** Map a header row to known fields; unknown columns are ignored. Returns objects keyed by field. */
export function csvToRows(table: string[][]): { rows: Record<string, string>[]; columns: string[]; unknown: string[] } {
  const [header = [], ...body] = table;
  const fields = header.map((h) => HEADER_ALIASES[h.trim().toLowerCase()] ?? null);
  const rows = body.map((r) => {
    const o: Record<string, string> = {};
    fields.forEach((f, i) => { if (f) o[f] = (r[i] ?? "").trim(); });
    return o;
  });
  return { rows, columns: fields.filter((f): f is string => !!f), unknown: header.filter((_, i) => !fields[i]) };
}
