import { api, type PersonRef } from "@aayama/sdk";

export type Status = "draft" | "submitted" | "approved" | "rejected" | "paid";
export interface Claim {
  id: string;
  project_id: string | null;
  project_name: string | null;
  claimant: PersonRef;
  title: string;
  amount_minor: number;
  currency: string;
  category: string;
  spent_on: string;
  notes: string;
  status: Status;
  submitted_at: string | null;
  decided_by: PersonRef | null;
  decided_at: string | null;
  decision_note: string;
  paid_at: string | null;
  transaction_id: string | null;
  has_receipt: boolean;
  receipt_name: string | null;
  created_at: string;
  can_approve: boolean;
  can_pay: boolean;
  can_edit: boolean;
}
export interface ClaimPage { items: Claim[]; next_cursor: string | null }
export interface PendingSummary { awaiting_my_approval: number; awaiting_payment: number; my_pending: number; my_pending_minor: number; currency: string }
export type Scope = "mine" | "approvals" | "payable";

const base = (ws: string) => `/workspaces/${ws}/reimbursements`;

export const claimsApi = {
  list: (ws: string, scope: Scope, cursor?: string) => api.get<ClaimPage>(`${base(ws)}/claims`, { query: { scope, cursor, limit: 50 } }),
  get: (ws: string, id: string) => api.get<Claim>(`${base(ws)}/claims/${id}`),
  create: (ws: string, body: Record<string, unknown>, idem: string) => api.post<Claim>(`${base(ws)}/claims`, body, { idempotencyKey: idem }),
  update: (ws: string, id: string, body: Record<string, unknown>) => api.patch<Claim>(`${base(ws)}/claims/${id}`, body),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/claims/${id}`),
  action: (ws: string, id: string, action: "submit" | "approve" | "reject" | "pay", note?: string) =>
    api.post<Claim>(`${base(ws)}/claims/${id}/${action}`, action === "approve" || action === "reject" ? { note: note ?? "" } : undefined),
  receiptUpload: (ws: string, id: string, file: File) =>
    api.post<{ url: string; path: string; token: string | null }>(`${base(ws)}/claims/${id}/receipt`, { filename: file.name, mime_type: file.type || "application/octet-stream", size_bytes: file.size }),
  receiptLink: (ws: string, id: string) => api.get<{ url: string; filename: string | null; mime_type: string | null }>(`${base(ws)}/claims/${id}/receipt`),
  summary: (ws: string) => api.get<PendingSummary>(`${base(ws)}/summary`),
};

export const claimKeys = {
  all: (ws: string) => ["workspace", ws, "reimbursements"] as const,
  list: (ws: string, scope: Scope) => ["workspace", ws, "reimbursements", "claims", { scope }] as const,
  one: (ws: string, id: string) => ["workspace", ws, "reimbursements", "claim", id] as const,
  summary: (ws: string) => ["workspace", ws, "reimbursements", "summary"] as const,
};

/** Uploads the file through a short-lived signed URL; the API never streams bytes. */
export async function uploadReceipt(ws: string, claimId: string, file: File) {
  const up = await claimsApi.receiptUpload(ws, claimId, file);
  const res = await fetch(up.url, { method: "PUT", body: file, headers: { "Content-Type": file.type || "application/octet-stream" } });
  if (!res.ok) throw new Error("Receipt upload failed");
}

export const STATUS_LABEL: Record<Status, string> = { draft: "Draft", submitted: "Awaiting approval", approved: "Approved", rejected: "Rejected", paid: "Paid" };
export const STATUS_TONE = { draft: "neutral", submitted: "warning", approved: "accent", rejected: "danger", paid: "success" } as const;
