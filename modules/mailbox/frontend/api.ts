import { api, newIdempotencyKey } from "@aayama/sdk";

export type Category = "inbox" | "important" | "follow_up" | "later" | "archived";
export const CATEGORIES: { key: Category; label: string; icon: string }[] = [
  { key: "inbox", label: "Inbox", icon: "inbox" },
  { key: "important", label: "Important", icon: "zap" },
  { key: "follow_up", label: "Follow up", icon: "alarm" },
  { key: "later", label: "Later", icon: "clock" },
  { key: "archived", label: "Archived", icon: "archive" },
];
export const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label])) as Record<Category, string>;

export interface Message {
  id: string;
  workspace_id: string;
  account_id: string | null;
  owner_id: string;
  owner_name: string | null;
  project_id: string | null;
  project_name: string | null;
  direction: "inbound" | "outbound";
  from_address: string;
  to_addresses: string[];
  subject: string;
  body_text: string;
  received_at: string;
  category: Category;
  is_read: boolean;
  is_mine: boolean;
}
export interface Counts { categories: { category: Category; total: number; unread: number }[]; unread: number }
export interface Rule { id: string; field: "from" | "subject" | "body"; contains: string; category: Category; position: number }
export interface Account { id: string; label: string; address: string }
export interface MessageInput {
  direction: "inbound" | "outbound"; from_address: string; to_addresses: string[]; subject: string; body_text: string;
  received_at?: string; category?: Category; project_id?: string | null; account_id?: string | null;
}

const b = (ws: string) => `/workspaces/${ws}/mailbox`;
export const mailApi = {
  list: (ws: string, p: { category?: Category; projectId?: string; unread?: boolean; q?: string; cursor?: string; limit?: number }) =>
    api.get<{ items: Message[]; next_cursor: string | null }>(`${b(ws)}/messages`, {
      query: { category: p.category, project_id: p.projectId, unread: p.unread, q: p.q, cursor: p.cursor, limit: p.limit ?? 40 },
    }),
  counts: (ws: string) => api.get<Counts>(`${b(ws)}/counts`),
  get: (ws: string, id: string) => api.get<Message>(`${b(ws)}/messages/${id}`),
  log: (ws: string, body: MessageInput) => api.post<Message>(`${b(ws)}/messages`, body, { idempotencyKey: newIdempotencyKey() }),
  update: (ws: string, id: string, body: { category?: Category; is_read?: boolean; project_id?: string | null }) =>
    api.patch<Message>(`${b(ws)}/messages/${id}`, body),
  remove: (ws: string, id: string) => api.del(`${b(ws)}/messages/${id}`),
  rules: (ws: string) => api.get<Rule[]>(`${b(ws)}/rules`),
  addRule: (ws: string, body: Omit<Rule, "id">) => api.post<Rule>(`${b(ws)}/rules`, body, { idempotencyKey: newIdempotencyKey() }),
  removeRule: (ws: string, id: string) => api.del(`${b(ws)}/rules/${id}`),
  accounts: (ws: string) => api.get<Account[]>(`${b(ws)}/accounts`),
  flags: (ws: string) => api.get<Record<string, boolean>>("/feature-flags", { query: { workspace_id: ws } }),
};
