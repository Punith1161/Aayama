import { describe, expect, it } from "vitest";
import { addWidget, applyGrid, forSave, gridChanged, readingOrder, removeWidget, visibleIds, type DashLayout } from "./layout";

const base = (p: Partial<DashLayout> = {}): DashLayout => ({ items: [], md: null, sm_order: [], hidden: [], ...p });

const l = base({
  items: [{ i: "a", x: 0, y: 0, w: 6, h: 4 }, { i: "b", x: 6, y: 0, w: 6, h: 4 }, { i: "c", x: 0, y: 4, w: 12, h: 3 }],
  hidden: ["c"],
});

describe("dashboard layout helpers", () => {
  it("shows placed, known, non-hidden widgets", () => {
    expect(visibleIds(l, () => true)).toEqual(["a", "b"]);
    expect(visibleIds(l, (id) => id !== "a")).toEqual(["b"]);
  });

  it("orders widgets top to bottom, left to right", () => {
    expect(readingOrder([{ i: "x", x: 6, y: 0, w: 6, h: 2 }, { i: "y", x: 0, y: 3, w: 6, h: 2 }, { i: "z", x: 0, y: 0, w: 6, h: 2 }]))
      .toEqual(["z", "x", "y"]);
  });

  it("saves md as null and the phone order as the reading order of shown widgets", () => {
    const saved = forSave({ ...l, md: [{ i: "a", x: 0, y: 0, w: 8, h: 4 }], sm_order: ["b", "a", "c"] });
    expect(saved.md).toBeNull();
    expect(saved.sm_order).toEqual(["a", "b"]);
  });

  it("removes by hiding and keeps the position", () => {
    const removed = removeWidget(l, "a");
    expect(removed.hidden).toEqual(["c", "a"]);
    expect(removed.items).toEqual(l.items);
    expect(removed.sm_order).toEqual(["b"]);
  });

  it("adds at the bottom of the shown widgets with the default size", () => {
    const added = addWidget(l, { id: "n", default_size: [4, 5] }, ["a", "b"]);
    expect(added.items.at(-1)).toEqual({ i: "n", x: 0, y: 4, w: 4, h: 5 });
    expect(added.sm_order).toEqual(["a", "b", "n"]);
  });

  it("re-adds a removed widget at the bottom and un-hides it", () => {
    const added = addWidget(l, { id: "c", default_size: [20, 3] }, ["a", "b"]);
    expect(added.hidden).toEqual([]);
    expect(added.items.filter((i) => i.i === "c")).toEqual([{ i: "c", x: 0, y: 4, w: 12, h: 3 }]);
  });

  it("writes a grid back without dropping widgets that are not shown", () => {
    const moved = applyGrid(l, [{ i: "a", x: 6, y: 0, w: 6, h: 4 }, { i: "b", x: 0, y: 0, w: 6, h: 4 }]);
    expect(moved.items.map((i) => i.i)).toEqual(["a", "b", "c"]);
    expect(moved.sm_order).toEqual(["b", "a"]);
  });

  it("detects grid moves and resizes only", () => {
    expect(gridChanged(l.items, [{ i: "a", x: 0, y: 0, w: 6, h: 4 }])).toBe(false);
    expect(gridChanged(l.items, [{ i: "a", x: 0, y: 0, w: 6, h: 5 }])).toBe(true);
    expect(gridChanged(l.items, [{ i: "new", x: 0, y: 0, w: 1, h: 1 }])).toBe(true);
  });
});
