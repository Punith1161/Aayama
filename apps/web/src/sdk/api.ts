"use client";
import { accessToken } from "@/lib/supabase";

const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

/** RFC 7807 problem returned by the API. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public problem: { type?: string; title?: string; detail?: string; errors?: { loc: (string | number)[]; msg: string }[]; [k: string]: unknown },
  ) {
    super(problem.detail || problem.title || `Request failed (${status})`);
  }
  get code() {
    return (this.problem.type ?? "").split("/").pop() ?? "";
  }
}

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
  const res = await fetch(buildUrl(path, opts.query), {
    method, headers, signal: opts.signal,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data ?? { title: res.statusText });
  return { data: data as T, etag: res.headers.get("etag"), status: res.status };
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
