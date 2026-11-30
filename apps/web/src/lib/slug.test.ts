import { describe, expect, it } from "vitest";
import { isValidSlug, previewSlug, slugify } from "./slug";

describe("slugify (mirrors core/slugs.py)", () => {
  it.each([
    ["Cfoverse Office", "cfoverse-office"],
    ["  Home   Admin  ", "home-admin"],
    ["Café Ünïcode", "cafe-unicode"],
    ["Atlas -- Freelance!!", "atlas-freelance"],
    ["R&D / Ops", "r-d-ops"],
    ["日本語", "untitled"],
    ["", "untitled"],
    ["a\tb", "a-b"],
  ])("%j → %s", (input, out) => expect(slugify(input)).toBe(out));

  it("truncates to 48 characters without a trailing hyphen", () => {
    const s = slugify("word ".repeat(30));
    expect(s.length).toBeLessThanOrEqual(48);
    expect(s.endsWith("-")).toBe(false);
  });

  it("suffixes reserved slugs like the server", () => {
    expect(previewSlug("Settings")).toBe("settings-space");
    expect(previewSlug("Today")).toBe("today-space");
    expect(previewSlug("My Office")).toBe("my-office");
  });

  it("validates slugs", () => {
    expect(isValidSlug("cfoverse-office")).toBe(true);
    expect(isValidSlug("Cfoverse")).toBe(false);
    expect(isValidSlug("a--b")).toBe(false);
    expect(isValidSlug("join")).toBe(false);
  });
});
