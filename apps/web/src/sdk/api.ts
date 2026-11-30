"use client";
import { accessToken } from "@/lib/supabase";
import { ApiError, NetworkError, type Problem } from "./errors";

export { ApiError, NetworkError } from "./errors";
export type { Problem } from "./errors";

const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined | string[]>;
  headers?: Record<string, string>;
  /** Sends If-Match for lost-update protection. */
  etag?: string | null;
  /** Sends Idempotency-Key so retries do not create duplicates. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface ApiResponse<T> {
  data: T;
  etag: string | null;
  status: number;
}

function buildUrl(path: string, query?: RequestOptions["query"]) {
  const url = new URL(path.startsWith("http") ? path : `${BASE}${path.startsWith("/api") ? "" : "/api/v1"}${path}`);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
    else url.searchParams.set(k, String(v));
  }
  return url.toString();
}

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
  const token = await accessToken();
  const headers: Record<string, string> = { Accept: "application/json", ...opts.headers };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.etag) headers["If-Match"] = opts.etag;
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method, headers, signal: opts.signal,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch (err) {
    // Cancellation is not a failure: let React Query / callers see the AbortError as-is.
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) throw err;
    throw new NetworkError(err);
  }
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, problemFrom(res, text));
  return { data: (text ? JSON.parse(text) : null) as T, etag: res.headers.get("etag"), status: res.status };
}

/** Error body as a problem. Proxies (Cloudflare, Render, nginx) answer 413/502/503/504 with HTML, not JSON. */
function problemFrom(res: Response, text: string): Problem {
  let problem: Problem = { title: res.statusText || `HTTP ${res.status}`, status: res.status };
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object") problem = parsed as Problem;
    } catch { /* non-JSON error page from a proxy */ }
  }
  const retryAfter = res.headers.get("retry-after");
  if (problem.retry_after === undefined && retryAfter && /^\d+$/.test(retryAfter)) problem.retry_after = Number(retryAfter);
  return problem;
}

/** Paths are relative to /api/v1 (e.g. `/workspaces/${id}/tasks`). */
export const api = {
  get: async <T>(path: string, opts?: RequestOptions) => (await request<T>("GET", path, opts)).data,
  post: async <T>(path: string, body?: unknown, opts?: RequestOptions) => (await request<T>("POST", path, { ...opts, body })).data,
  put: async <T>(path: string, body?: unknown, opts?: RequestOptions) => (await request<T>("PUT", path, { ...opts, body })).data,
  patch: async <T>(path: string, body?: unknown, opts?: RequestOptions) => (await request<T>("PATCH", path, { ...opts, body })).data,
  del: async <T = void>(path: string, body?: unknown, opts?: RequestOptions) => (await request<T>("DELETE", path, { ...opts, body })).data,
  raw: request,
};

export function newIdempotencyKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

/** Format integer minor units for display. Money is never a float in storage. */
export function formatMoney(amountMinor: number, currency = "INR", locale = "en-IN") {
  const exp = ["JPY", "KRW"].includes(currency) ? 0 : 2;
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amountMinor / 10 ** exp);
}

/** Parse "1,234.50" into minor units (123450). Returns null when invalid. */
export function parseMoney(input: string, currency = "INR"): number | null {
  const exp = ["JPY", "KRW"].includes(currency) ? 0 : 2;
  const clean = input.replace(/[^\d.-]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  const sign = whole!.startsWith("-") ? -1 : 1;
  return sign * (Math.abs(parseInt(whole!, 10)) * 10 ** exp + parseInt((frac + "00").slice(0, exp) || "0", 10));
}
