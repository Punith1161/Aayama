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
  source: "manual" | "gmail" | "hostinger_mail";
  source_folder: string | null;
}
export interface Counts { categories: { category: Category; total: number; unread: number }[]; unread: number }
export type RuleField = "from" | "subject" | "body" | "folder";
export type MatchType = "contains" | "equals";
export interface Rule {
  id: string; field: RuleField; match_type: MatchType; contains: string; category: Category | null;
  project_id: string | null; project_name: string | null; position: number;
}
export type RuleInput = Pick<Rule, "field" | "match_type" | "contains" | "category" | "project_id" | "position">;
export type SyncProvider = "gmail" | "hostinger_mail";
export interface SyncConfig {
  enabled: boolean; owner_id: string; owner_name: string | null; is_mine: boolean; folders: string[]; lookback_days: number;
  last_synced_at: string | null; last_status: "ok" | "error" | null; last_error: string | null; last_count: number;
}
export interface SyncAccount {
  provider: SyncProvider; name: string; connected: boolean; connection_status: string | null; account_email: string | null;
  can_manage: boolean; sync: SyncConfig | null;
}
export interface SyncRun { ok: boolean; message: string; fetched: number; inserted: number; routed: number; account: SyncAccount }
export interface SyncFolder { name: string; system: boolean }
export interface ClientEmail { client_id: string; name: string; email: string }
export interface Account { id: string; label: string; address: string }
export interface MessageInput {
  direction: "inbound" | "outbound"; from_address: string; to_addresses: string[]; subject: string; body_text: string;
  received_at?: string; category?: Category; account_id?: string | null;
  /** Leave out to let rules route it; `null` keeps it private. */
  project_id?: string | null;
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
  addRule: (ws: string, body: RuleInput) => api.post<Rule>(`${b(ws)}/rules`, body, { idempotencyKey: newIdempotencyKey() }),
  updateRule: (ws: string, id: string, body: Partial<RuleInput>) => api.patch<Rule>(`${b(ws)}/rules/${id}`, body),
  applyRules: (ws: string) => api.post<{ scanned: number; categorised: number; linked: number }>(`${b(ws)}/rules/apply`),
  clientEmails: (ws: string) => api.get<ClientEmail[]>(`${b(ws)}/client-emails`),
  syncAccounts: (ws: string) => api.get<SyncAccount[]>(`${b(ws)}/sync`),
  configureSync: (ws: string, provider: SyncProvider, body: { enabled: boolean; folders: string[]; lookback_days: number }) =>
    api.put<SyncAccount>(`${b(ws)}/sync/${provider}`, body),
  removeSync: (ws: string, provider: SyncProvider) => api.del(`${b(ws)}/sync/${provider}`),
  syncFolders: (ws: string, provider: SyncProvider) => api.get<SyncFolder[]>(`${b(ws)}/sync/${provider}/folders`),
  runSync: (ws: string, provider: SyncProvider) => api.post<SyncRun>(`${b(ws)}/sync/${provider}/run`),
  removeRule: (ws: string, id: string) => api.del(`${b(ws)}/rules/${id}`),
  accounts: (ws: string) => api.get<Account[]>(`${b(ws)}/accounts`),
};
