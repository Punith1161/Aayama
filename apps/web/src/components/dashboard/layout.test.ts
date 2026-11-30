import { describe, expect, it } from "vitest";
import { addWidget, applyGrid, deriveMd, moveInStack, phoneOrder, removeWidget, visibleIds, type DashLayout } from "./layout";

const base = (p: Partial<DashLayout> = {}): DashLayout => ({ items: [], md: null, sm_order: [], hidden: [], ...p });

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
});

describe("layout operations", () => {
  const l = base({
    items: [{ i: "a", x: 0, y: 0, w: 6, h: 4 }, { i: "b", x: 6, y: 0, w: 6, h: 4 }, { i: "c", x: 0, y: 4, w: 12, h: 3 }],
    hidden: ["c"],
  });

  it("shows placed, known, non-hidden widgets", () => {
    expect(visibleIds(l, () => true)).toEqual(["a", "b"]);
    expect(visibleIds(l, (id) => id !== "a")).toEqual(["b"]);
  });

  it("removes by hiding and adds back at the bottom with the old size", () => {
    const removed = removeWidget(l, "a");
    expect(removed.hidden).toEqual(["c", "a"]);
    expect(removed.items).toEqual(l.items);
    const added = addWidget(removed, { id: "a", default_size: [4, 4] });
    expect(added.hidden).toEqual(["c"]);
    expect(added.items.at(-1)).toEqual({ i: "a", x: 0, y: 7, w: 6, h: 4 });
    expect(added.sm_order).toEqual(["a"]);
  });

  it("adds a new widget with its default size and keeps a custom tablet layout", () => {
    const withMd = base({ items: [{ i: "a", x: 0, y: 0, w: 12, h: 2 }], md: [{ i: "a", x: 0, y: 0, w: 8, h: 2 }] });
    const added = addWidget(withMd, { id: "n", default_size: [10, 3] });
    expect(added.items.at(-1)).toEqual({ i: "n", x: 0, y: 2, w: 10, h: 3 });
    expect(added.md).toEqual([{ i: "a", x: 0, y: 0, w: 8, h: 2 }, { i: "n", x: 0, y: 2, w: 8, h: 3 }]);
  });

  it("orders the phone stack by saved order, then reading order", () => {
    expect(phoneOrder(base({ ...l, sm_order: ["b"] }), ["a", "b"])).toEqual(["b", "a"]);
    expect(phoneOrder(l, ["b", "a"])).toEqual(["a", "b"]);
  });

  it("moves within the phone stack and ignores moves past either end", () => {
    expect(moveInStack(l, ["a", "b"], "b", -1).sm_order).toEqual(["b", "a"]);
    expect(moveInStack(l, ["a", "b"], "a", -1)).toBe(l);
    expect(moveInStack(l, ["a", "b"], "b", 1)).toBe(l);
  });

  it("writes a grid back without dropping widgets that are not shown", () => {
    const moved = applyGrid(l, "lg", [{ i: "a", x: 6, y: 0, w: 6, h: 4 }, { i: "b", x: 0, y: 0, w: 6, h: 4 }]);
    expect(moved.items.map((i) => i.i)).toEqual(["a", "b", "c"]);
    const tablet = applyGrid(l, "md", [{ i: "a", x: 0, y: 0, w: 8, h: 4 }]);
    expect(tablet.items).toEqual(l.items);
    expect(tablet.md?.map((i) => i.i)).toEqual(["a", "b", "c"]);
  });
});
