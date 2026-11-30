import { describe, expect, it } from "vitest";
import {
  ApiError, DEFAULT_UPLOAD_LIMIT_BYTES, HTTP_ERRORS, NetworkError, describeError, errorMessage, formatBytes,
  httpErrorInfo, retryAfterOf, safeReturnTo, signInHref,
} from "./errors";

const problem = (status: number, extra: Record<string, unknown> = {}) =>
  new ApiError(status, { type: `https://aayama.app/problems/${extra.code ?? "x"}`, title: "T", status, ...extra });

describe("HTTP_ERRORS table", () => {
  it.each([400, 401, 403, 404, 408, 409, 413, 422, 429, 500, 502, 503, 504])("has copy and a primary action for %i", (s) => {
    const info = HTTP_ERRORS[s]!;
    expect(info.status).toBe(s);
    expect(info.title.length).toBeGreaterThan(3);
    expect(info.description.length).toBeGreaterThan(10);
    expect(info.actions.length).toBeGreaterThan(0);
  });

  it("falls back to generic copy for unknown codes", () => {
    expect(httpErrorInfo(418).label).toBe("Request error");
    expect(httpErrorInfo(599).label).toBe("Server error");
    expect(httpErrorInfo(599).actions[0]).toBe("retry");
  });

  it("asks a signed-out user to sign in again", () => {
    expect(HTTP_ERRORS[401]!.actions[0]).toBe("sign-in");
  });
});

describe("describeError", () => {
  it("maps network failures to a 502-style retry message", () => {
    for (const err of [new NetworkError(new TypeError("Failed to fetch")), new TypeError("Failed to fetch")]) {
      const d = describeError(err);
      expect(d.status).toBe(0);
      expect(d.title).toBe("Can't reach the server");
      expect(d.actions[0]).toBe("retry");
    }
    expect(new NetworkError() instanceof ApiError).toBe(false);
  });

  it("treats unknown throwables as a generic failure", () => {
    const d = describeError(new Error("boom"));
    expect(d.code).toBe("unknown");
    expect(d.description).toBe("Something went wrong. Please try again.");
  });

  it("explains 404 as deleted or no access, and module-disabled specially", () => {
    expect(describeError(problem(404)).description).toMatch(/deleted|no longer have access/);
    expect(describeError(problem(404, { code: "module-disabled" })).description).toMatch(/isn't enabled/);
  });

  it("offers reload for 409 and 412", () => {
    expect(describeError(problem(409)).actions[0]).toBe("reload");
    expect(describeError(problem(412)).actions[0]).toBe("reload");
  });

  it("mentions the size limit for 413 (from the problem, else the upload default)", () => {
    const own = describeError(problem(413, { limit_bytes: 10 * 1024 * 1024 }));
    expect(own.limitBytes).toBe(10 * 1024 * 1024);
    expect(own.description).toContain("10 MB");
    const fallback = describeError(problem(413));
    expect(fallback.limitBytes).toBe(DEFAULT_UPLOAD_LIMIT_BYTES);
    expect(fallback.description).toContain("25 MB");
  });

  it("lists 422 field errors in plain language", () => {
    const d = describeError(problem(422, { errors: [{ loc: ["body", "due_date"], msg: "Invalid date" }, { loc: ["body"], msg: "Field required" }] }));
    expect(d.details).toEqual(["Due date: Invalid date", "Field required"]);
    expect(errorMessage(problem(422, { errors: [{ loc: ["body", "name"], msg: "Too short" }] }))).toBe("Some details need fixing: Name: Too short");
  });

  it("tells the user how long to wait on 429", () => {
    const d = describeError(problem(429, { retry_after: 12 }));
    expect(d.retryAfter).toBe(12);
    expect(d.description).toContain("12 seconds");
    expect(retryAfterOf(problem(429))).toBe(60);
    expect(retryAfterOf(problem(500))).toBeNull();
  });

  it("keeps the request id for support", () => {
    expect(describeError(problem(500, { request_id: "abc123" })).requestId).toBe("abc123");
  });

  it("uses the server's wording for business-rule failures", () => {
    const err = new ApiError(409, { title: "Conflict", detail: "That slug is already taken" });
    expect(errorMessage(err)).toBe("That slug is already taken");
    expect(errorMessage(new NetworkError())).toMatch(/^Can't reach the server\./);
  });
});

describe("helpers", () => {
  it("formats byte sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });

  it("only allows same-origin return URLs", () => {
    expect(safeReturnTo("/w/home/tasks?x=1")).toBe("/w/home/tasks?x=1");
    expect(safeReturnTo("//evil.example")).toBe("/today");
    expect(safeReturnTo("https://evil.example")).toBe("/today");
    expect(signInHref("/w/home")).toBe("/login?next=%2Fw%2Fhome");
  });
});
