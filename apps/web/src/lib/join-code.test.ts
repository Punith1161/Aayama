import { describe, expect, it } from "vitest";
import { ambiguousChars, extractJoinCode, formatJoinCode, isCompleteJoinCode } from "./join-code";

describe("join code formatting", () => {
  it.each([
    ["", ""],
    ["c", "C"],
    ["cfo", "CFO"],
    ["cfo7", "CFO-7"],
    ["cfo7k3q", "CFO-7K3Q"],
    ["cfo7k3q9", "CFO-7K3Q-9"],
    ["cfo7k3q9xf2", "CFO-7K3Q-9XF2"],
    ["CFO-7K3Q-9XF2", "CFO-7K3Q-9XF2"],
    ["cfo 7k3q 9xf2", "CFO-7K3Q-9XF2"],
    ["cfo-7k3q-9xf2-extra", "CFO-7K3Q-9XF2"],
  ])("%j → %j", (input, out) => expect(formatJoinCode(input)).toBe(out));

  it("recognises complete codes", () => {
    expect(isCompleteJoinCode("CFO-7K3Q-9XF2")).toBe(true);
    expect(isCompleteJoinCode("CFO-7K3Q-9XF")).toBe(false);
    expect(isCompleteJoinCode("CFO-7K3Q-9XF0")).toBe(false); // 0 is not in the alphabet
    expect(isCompleteJoinCode("OIL-7K3Q-9XF2")).toBe(true);  // prefix comes from the org slug
  });

  it("flags ambiguous characters only after the prefix", () => {
    expect(ambiguousChars("OIL-7K3Q-9XF2")).toEqual([]);
    expect(ambiguousChars("CFO-7K3O-1XF0")).toEqual(["O", "1", "0"]);
  });

  it("extracts codes from pasted links", () => {
    expect(extractJoinCode("https://aayama.app/join/CFO-7K3Q-9XF2")).toBe("CFO-7K3Q-9XF2");
    expect(extractJoinCode("Use code cfo7k3q9xf2 to join")).toBe("CFO-7K3Q-9XF2");
  });
});
