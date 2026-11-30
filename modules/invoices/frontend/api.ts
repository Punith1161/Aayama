import { api } from "@aayama/sdk";
import type { BadgeTone } from "@aayama/ui";

export type InvoiceStatus = "draft" | "sent" | "paid" | "overdue" | "void";

export interface InvoiceItem {
  id: string;
  position: number;
  description: string;
  quantity: string;
  unit_price_minor: number;
  tax_rate_bp: number;
  line_total_minor: number;
}

export interface Invoice {
  id: string;
  workspace_id: string;
  number: string;
  client_id: string;
  client: { id: string; name: string; email: string; billing_address: string } | null;
  project_id: string | null;
  status: InvoiceStatus;
  issue_date: string;
  due_date: string;
  currency: string;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  notes: string;
  sent_at: string | null;
  paid_on: string | null;
  voided_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvoiceDetail extends Invoice { items: InvoiceItem[]; allowed_transitions: InvoiceStatus[] }

export interface Summary {
  totals: { currency: string; outstanding_minor: number; outstanding_count: number; overdue_minor: number; overdue_count: number }[];
  attention: Invoice[];
  today: string;
}

export interface ClientOption { id: string; name: string; currency: string; payment_terms_days: number }

export interface ItemInput { description: string; quantity: string; unit_price_minor: number; tax_rate_bp: number }

export interface InvoiceInput {
  client_id: string;
  project_id: string | null;
  issue_date: string;
  due_date: string;
  currency: string;
  notes: string;
  items: ItemInput[];
}

const base = (ws: string) => `/workspaces/${ws}/invoices`;

export const invoicesApi = {
  list: (ws: string, status?: string, cursor?: string) =>
    api.get<{ items: Invoice[]; next_cursor: string | null }>(base(ws), { query: { status, cursor, limit: 50 } }),
  summary: (ws: string, attention = 10) => api.get<Summary>(`${base(ws)}/summary`, { query: { attention_limit: attention } }),
  clientOptions: (ws: string) => api.get<ClientOption[]>(`${base(ws)}/client-options`),
  get: (ws: string, ref: string) => api.raw<InvoiceDetail>("GET", `${base(ws)}/${encodeURIComponent(ref)}`),
  create: (ws: string, body: InvoiceInput, idem: string) => api.post<InvoiceDetail>(base(ws), body, { idempotencyKey: idem }),
  update: (ws: string, ref: string, body: Partial<InvoiceInput>, etag?: string | null) =>
    api.raw<InvoiceDetail>("PATCH", `${base(ws)}/${encodeURIComponent(ref)}`, { body, etag }),
  remove: (ws: string, ref: string) => api.del(`${base(ws)}/${encodeURIComponent(ref)}`),
  send: (ws: string, ref: string) => api.post<InvoiceDetail>(`${base(ws)}/${encodeURIComponent(ref)}/send`),
  markPaid: (ws: string, ref: string, paid_on?: string) =>
    api.post<InvoiceDetail>(`${base(ws)}/${encodeURIComponent(ref)}/mark-paid`, { paid_on: paid_on || null }),
  void: (ws: string, ref: string) => api.post<InvoiceDetail>(`${base(ws)}/${encodeURIComponent(ref)}/void`),
};

export const invoiceKeys = {
  all: (ws: string) => ["workspace", ws, "invoices"] as const,
  list: (ws: string, status: string) => ["workspace", ws, "invoices", "list", { status }] as const,
  summary: (ws: string) => ["workspace", ws, "invoices", "summary"] as const,
  detail: (ws: string, ref: string) => ["workspace", ws, "invoices", "detail", ref] as const,
  clients: (ws: string) => ["workspace", ws, "invoices", "client-options"] as const,
};

export const STATUS_LABEL: Record<InvoiceStatus, string> = { draft: "Draft", sent: "Sent", paid: "Paid", overdue: "Overdue", void: "Void" };
export const STATUS_TONE: Record<InvoiceStatus, BadgeTone> = { draft: "neutral", sent: "accent", paid: "success", overdue: "danger", void: "neutral" };

// ------------------------------------------------------------------ money maths (mirrors backend domain.py)
/** "1.5" → 1500 thousandths; null when invalid or more than 3 decimals. */
export function parseQuantity(input: string): number | null {
  const s = input.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  const milli = parseInt(w!, 10) * 1000 + parseInt((f + "000").slice(0, 3), 10);
  return milli > 0 ? milli : null;
}

/** quantity × unit price, half-up to whole minor units (integer arithmetic; matches the server). */
export function lineTotal(qtyMilli: number, unitPriceMinor: number): number {
  return Math.floor((qtyMilli * unitPriceMinor + 500) / 1000);
}

export function lineTax(lineTotalMinor: number, bp: number): number {
  return Math.floor((lineTotalMinor * bp + 5000) / 10000);
}

export function minorToInput(minor: number, currency: string): string {
  const exp = ["JPY", "KRW"].includes(currency) ? 0 : 2;
  return (minor / 10 ** exp).toFixed(exp);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
