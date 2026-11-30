/*
 * Error vocabulary shared by the API client, ErrorState and the full-page error routes.
 * Pure TypeScript (no React, no Supabase) so it is unit-testable and safe to import anywhere.
 * ONE table (HTTP_ERRORS) maps status codes to what the user sees and can do next.
 */

export interface Problem {
  type?: string;
  title?: string;
  detail?: string;
  status?: number;
  errors?: { loc: (string | number)[]; msg: string; type?: string }[];
  retry_after?: number | string;
  limit_bytes?: number;
  request_id?: string;
  [k: string]: unknown;
}

/** RFC 7807 problem returned by the API. `status` 0 means the request never got an HTTP answer. */
export class ApiError extends Error {
  constructor(public status: number, public problem: Problem) {
    super(problem.detail || problem.title || `Request failed (${status})`);
    this.name = "ApiError";
  }
  get code() {
    return (this.problem.type ?? "").split("/").pop() ?? "";
  }
}

/** The API could not be reached at all (offline, DNS, CORS, server down). Deliberately NOT an ApiError:
 * callers treat ApiError as "the server answered", and React Query keeps retrying these (providers.tsx). */
export class NetworkError extends Error {
  readonly status = 0;
  constructor(cause?: unknown) {
    super("Can't reach the server. Check your connection and try again.");
    this.name = "NetworkError";
    if (cause !== undefined) Object.defineProperty(this, "cause", { value: cause });
  }
}

/** Largest file the Documents module accepts (mirrors the API's check_upload cap). */
export const DEFAULT_UPLOAD_LIMIT_BYTES = 25 * 1024 * 1024;

export type ErrorAction = "retry" | "reload" | "sign-in" | "back" | "home" | "wait" | "contact";
export type ErrorMood = "waiting" | "thinking" | "flying" | "landing";

export interface HttpErrorInfo {
  status: number;
  /** Short label shown next to the code, e.g. "Bad gateway". */
  label: string;
  title: string;
  description: string;
  mood: ErrorMood;
  /** In priority order: the first one is the primary action. */
  actions: ErrorAction[];
}

const e = (status: number, label: string, title: string, description: string, mood: ErrorMood, actions: ErrorAction[]): HttpErrorInfo =>
  ({ status, label, title, description, mood, actions });

export const HTTP_ERRORS: Record<number, HttpErrorInfo> = {
  0: e(0, "Offline", "Can't reach the server",
    "Aayama's server isn't answering. You may be offline, or the service is restarting. Your work in this tab is kept.", "flying", ["retry", "home"]),
  400: e(400, "Bad request", "That request didn't make sense",
    "Something in the request was malformed. Go back and try again; if it keeps happening, reload the page.", "thinking", ["back", "reload", "home"]),
  401: e(401, "Signed out", "Your session has ended",
    "For your security you've been signed out. Sign in again and we'll bring you back here.", "waiting", ["sign-in", "home"]),
  403: e(403, "No access", "You don't have access to this",
    "Your role in this workspace doesn't allow this. Ask a workspace admin if you think you should have access.", "waiting", ["back", "home", "contact"]),
  404: e(404, "Not found", "We couldn't find that",
    "It may have been moved or deleted, or you may not have access to it any more.", "thinking", ["home", "back"]),
  408: e(408, "Timeout", "That took too long",
    "The request timed out before it finished. Check your connection and try again.", "waiting", ["retry", "home"]),
  409: e(409, "Conflict", "This was changed elsewhere",
    "Someone (maybe you, in another tab) changed this at the same time. Reload to see the latest version, then reapply your change.", "thinking", ["reload", "back"]),
  412: e(412, "Changed", "This was changed elsewhere",
    "This item changed since you opened it. Reload to get the latest version before saving again.", "thinking", ["reload", "back"]),
  413: e(413, "File too large", "That's too large to upload",
    "The file or request is bigger than the limit. Try a smaller file, or compress it first.", "waiting", ["back", "home"]),
  422: e(422, "Invalid data", "Some details need fixing",
    "A few fields didn't pass validation. Check the highlighted details and try again.", "thinking", ["back", "retry"]),
  429: e(429, "Too many requests", "Slow down a little",
    "You've made a lot of requests in a short time. Wait a moment, then try again.", "waiting", ["wait", "home"]),
  500: e(500, "Server error", "Something went wrong on our side",
    "An unexpected error occurred. It has been logged. Try again; if it keeps happening, contact your admin.", "thinking", ["retry", "home", "contact"]),
  502: e(502, "Bad gateway", "Can't reach the server",
    "Aayama's API isn't responding right now. It's usually back within a minute.", "flying", ["retry", "home"]),
  503: e(503, "Maintenance", "We'll be right back",
    "Aayama is briefly unavailable for maintenance or a restart. Please try again in a few minutes.", "landing", ["retry", "home"]),
  504: e(504, "Timeout", "The server took too long",
    "The server didn't answer in time. Your change may or may not have been saved, so reload before retrying.", "waiting", ["retry", "home"]),
};

/** Table entry for a status, with a generic fallback for unknown 4xx/5xx codes. */
export function httpErrorInfo(status: number): HttpErrorInfo {
  const known = HTTP_ERRORS[status];
  if (known) return known;
  if (status >= 500) return e(status, "Server error", "Something went wrong on our side",
    "The server couldn't complete this request. Please try again in a moment.", "thinking", ["retry", "home", "contact"]);
  if (status >= 400) return e(status, "Request error", "Something went wrong",
    "We couldn't complete that request. Go back and try again.", "thinking", ["back", "home"]);
  return e(status, "Error", "Something went wrong", "Please try again.", "thinking", ["retry", "home"]);
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

/** Seconds to wait, from a problem's `retry_after` (falls back to 60 s for a 429 without one). */
export function retryAfterOf(err: unknown): number | null {
  if (!(err instanceof ApiError)) return null;
  const v = Number(err.problem.retry_after);
  if (Number.isFinite(v) && v > 0) return Math.ceil(v);
  return err.status === 429 ? 60 : null;
}

/** Only same-origin relative paths are allowed as a return URL. */
export function safeReturnTo(path: string | null | undefined, fallback = "/today") {
  return path && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\") ? path : fallback;
}

export function signInHref(returnTo?: string | null) {
  return `/login?next=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

export interface DescribedError extends HttpErrorInfo {
  code: string;
  /** Field-level messages for 422 ("Name: field required"). */
  details: string[];
  retryAfter: number | null;
  limitBytes: number | null;
  requestId: string | null;
}

function humanLoc(loc: (string | number)[]) {
  const parts = loc.filter((p) => p !== "body" && p !== "query" && p !== "path");
  const field = parts.map(String).join(" › ").replace(/_/g, " ");
  return field ? field.charAt(0).toUpperCase() + field.slice(1) : "";
}

function isNetworkFailure(err: unknown) {
  return err instanceof NetworkError || (err instanceof TypeError && /fetch|network|load failed/i.test(err.message));
}

/** Turn anything thrown by `api.*` (or fetch) into user-facing copy and next steps. */
export function describeError(err: unknown, opts: { uploadLimitBytes?: number } = {}): DescribedError {
  if (isNetworkFailure(err)) {
    return { ...HTTP_ERRORS[0]!, code: "network", details: [], retryAfter: null, limitBytes: null, requestId: null };
  }
  if (!(err instanceof ApiError)) {
    return { ...httpErrorInfo(500), title: "Something went wrong", description: "Something went wrong. Please try again.",
      code: "unknown", details: [], retryAfter: null, limitBytes: null, requestId: null };
  }
  const info = httpErrorInfo(err.status);
  const p = err.problem;
  const out: DescribedError = {
    ...info, code: err.code || `http-${err.status}`, details: [], retryAfter: null, limitBytes: null,
    requestId: typeof p.request_id === "string" ? p.request_id : null,
  };
  // Server-written detail is more specific than the generic copy for these statuses.
  const specific = p.detail && p.detail !== p.title ? p.detail : null;
  switch (err.status) {
    case 400:
    case 409:
      if (specific) out.description = `${specific}.`.replace(/\.\.$/, ".");
      break;
    case 404:
      out.title = "Not available";
      out.description = "This item was deleted, moved, or you no longer have access to it.";
      if (err.code === "module-disabled") out.description = "This module isn't enabled in this workspace.";
      break;
    case 413: {
      const limit = typeof p.limit_bytes === "number" ? p.limit_bytes : opts.uploadLimitBytes ?? DEFAULT_UPLOAD_LIMIT_BYTES;
      out.limitBytes = limit;
      out.description = specific && !/limit/i.test(specific)
        ? `${specific} The maximum size is ${formatBytes(limit)}.`
        : `The maximum size is ${formatBytes(limit)}. Try a smaller file, or compress it first.`;
      break;
    }
    case 422:
      out.details = (p.errors ?? []).map((x) => {
        const where = humanLoc(x.loc ?? []);
        return where ? `${where}: ${x.msg}` : x.msg;
      });
      if (!out.details.length && specific) out.description = specific;
      break;
    case 429: {
      out.retryAfter = retryAfterOf(err);
      out.description = `You've made a lot of requests in a short time. Try again in ${out.retryAfter} seconds.`;
      break;
    }
    case 503:
      out.retryAfter = retryAfterOf(err);
      break;
  }
  return out;
}

/** One-line message for toasts and inline form errors. */
export function errorMessage(err: unknown) {
  const d = describeError(err);
  if (d.details.length) return `${d.title}: ${d.details.join("; ")}`;
  // The API's own wording is the most precise for business-rule failures ("Name already taken").
  if (err instanceof ApiError && [400, 403, 409, 422].includes(err.status) && err.problem.detail) return err.message;
  return d.status === 0 || d.status >= 500 || d.status === 401 ? `${d.title}. ${d.description}` : d.description;
}
