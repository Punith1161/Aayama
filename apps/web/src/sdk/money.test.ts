import { describe, expect, it, vi } from "vitest";

// api.ts imports the Supabase client for auth headers; money helpers don't need it.
vi.mock("@/lib/supabase", () => ({ accessToken: async () => null, supabase: () => ({}) }));
const { formatMoney, parseMoney } = await import("./api");

describe("parseMoney", () => {
  it.each([
    ["1,234.50", "INR", 123450],
    ["1234", "INR", 123400],
    ["0.5", "USD", 50],
    ["0.05", "USD", 5],
    ["12.345", "USD", 1234],
    ["₹ 2,000", "INR", 200000],
    ["-10.25", "EUR", -1025],
    ["500", "JPY", 500],
    ["500.7", "JPY", 500],
  ])("%j %s → %d", (input, cur, out) => expect(parseMoney(input, cur)).toBe(out));

  it.each(["", "abc", "1.2.3", "--5", "."])("rejects %j", (input) => expect(parseMoney(input)).toBeNull());
});

describe("formatMoney", () => {
  it("formats minor units", () => {
    expect(formatMoney(123450, "INR", "en-IN")).toBe("₹1,234.50");
    expect(formatMoney(5, "USD", "en-US")).toBe("$0.05");
    expect(formatMoney(500, "JPY", "en-US")).toBe("¥500");
  });

  it("round-trips with parseMoney", () => {
    for (const v of [0, 1, 99, 123456789]) {
      const s = formatMoney(v, "USD", "en-US");
      expect(parseMoney(s, "USD")).toBe(v);
    }
  });
});
