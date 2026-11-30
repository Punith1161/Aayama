import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ accessToken: async () => null, supabase: () => ({}) }));
const { deriveMd } = await import("./dashboard");

describe("deriveMd (12-col → 8-col)", () => {
  it("scales widths and x positions", () => {
    expect(deriveMd([{ i: "a", x: 0, y: 0, w: 6, h: 4 }, { i: "b", x: 6, y: 0, w: 6, h: 4 }])).toEqual([
      { i: "a", x: 0, y: 0, w: 4, h: 4 },
      { i: "b", x: 4, y: 0, w: 4, h: 4 },
    ]);
  });

  it("clamps widths to 2..8 and keeps items inside the grid", () => {
    const out = deriveMd([{ i: "tiny", x: 11, y: 2, w: 1, h: 2 }, { i: "full", x: 0, y: 3, w: 12, h: 3 }]);
    expect(out[0]).toEqual({ i: "tiny", x: 6, y: 2, w: 2, h: 2 });
    expect(out[1]).toEqual({ i: "full", x: 0, y: 3, w: 8, h: 3 });
    for (const it of out) expect(it.x + it.w).toBeLessThanOrEqual(8);
  });

  it("keeps y, h and ids unchanged", () => {
    const items = [{ i: "x", x: 3, y: 7, w: 5, h: 9 }];
    const [o] = deriveMd(items);
    expect(o).toMatchObject({ i: "x", y: 7, h: 9 });
  });
});
