import { api } from "@aayama/sdk";

export interface ClientContact { id: string; client_id: string; name: string; email: string; phone: string; role: string; created_at: string }

export interface Client {
  id: string;
  workspace_id: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  billing_address: string;
  tax_id: string;
  currency: string;
  default_rate_minor: number | null;
  payment_terms_days: number;
  notes: string;
  archived_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  contact_count: number;
}

export interface ClientDetail extends Client { contacts: ClientContact[] }

export interface ClientInput {
  name: string;
  company: string;
  email: string;
  phone: string;
  billing_address: string;
  tax_id: string;
  currency: string | null;
  default_rate_minor: number | null;
  payment_terms_days: number;
  notes: string;
}

export type ContactInput = Pick<ClientContact, "name" | "email" | "phone" | "role">;

const base = (ws: string) => `/workspaces/${ws}/clients`;

export const clientsApi = {
  list: (ws: string, q?: string, includeArchived?: boolean, cursor?: string) =>
    api.get<{ items: Client[]; next_cursor: string | null }>(base(ws), { query: { q, include_archived: includeArchived || undefined, cursor, limit: 50 } }),
  recent: (ws: string, limit = 5) => api.get<Client[]>(`${base(ws)}/recent`, { query: { limit } }),
  get: (ws: string, id: string) => api.raw<ClientDetail>("GET", `${base(ws)}/${id}`),
  create: (ws: string, body: ClientInput & { contacts?: ContactInput[] }, idem: string) =>
    api.post<ClientDetail>(base(ws), body, { idempotencyKey: idem }),
  update: (ws: string, id: string, body: Partial<ClientInput> & { archived?: boolean }, etag?: string | null) =>
    api.raw<ClientDetail>("PATCH", `${base(ws)}/${id}`, { body, etag }),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/${id}`),
  addContact: (ws: string, id: string, body: ContactInput) => api.post<ClientContact>(`${base(ws)}/${id}/contacts`, body),
  updateContact: (ws: string, id: string, cid: string, body: Partial<ContactInput>) =>
    api.patch<ClientContact>(`${base(ws)}/${id}/contacts/${cid}`, body),
  removeContact: (ws: string, id: string, cid: string) => api.del(`${base(ws)}/${id}/contacts/${cid}`),
};

export const clientKeys = {
  all: (ws: string) => ["workspace", ws, "clients"] as const,
  list: (ws: string, filters: { q: string; archived: boolean }) => ["workspace", ws, "clients", "list", filters] as const,
  detail: (ws: string, id: string) => ["workspace", ws, "clients", "detail", id] as const,
  recent: (ws: string) => ["workspace", ws, "clients", "recent"] as const,
};
