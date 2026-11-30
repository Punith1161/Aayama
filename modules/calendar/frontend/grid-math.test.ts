import { describe, expect, it } from "vitest";
import {
  atMinute, clickRange, daySegment, dragRange, floorTo, formatMinutes, initialScrollMinutes, isDrag, layoutColumns,
  minuteOfDay, minutesToPx, moveBy, moveSlot, pxToMinutes, rangeLabel, resizeEnd, roundTo, snapDelta,
} from "./grid-math";
import { parseView, rangeFor, step, titleFor } from "./dates";

const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

describe("slot snapping", () => {
  it("floors and rounds to 15-minute steps", () => {
    expect(floorTo(14)).toBe(0);
    expect(floorTo(15)).toBe(15);
    expect(floorTo(44)).toBe(30);
    expect(roundTo(7)).toBe(0);
    expect(roundTo(8)).toBe(15);
    expect(floorTo(59, 30)).toBe(30);
  });
  it("converts between pixels and minutes and clamps to the day", () => {
    expect(minutesToPx(60)).toBe(48);
    expect(pxToMinutes(72)).toBe(90);
    expect(pxToMinutes(-10)).toBe(0);
    expect(pxToMinutes(99_999)).toBe(1440);
  });
  it("snaps pixel deltas to 15 minutes, rounding small jitters to zero", () => {
    expect(snapDelta(5)).toBe(0);
    expect(snapDelta(-5)).toBe(0);
    expect(snapDelta(12)).toBe(15);
    expect(snapDelta(-40)).toBe(-45);
    expect(snapDelta(48)).toBe(60);
  });
  it("formats minutes", () => {
    expect(formatMinutes(0)).toBe("00:00");
    expect(formatMinutes(630)).toBe("10:30");
    expect(formatMinutes(1440)).toBe("00:00");
    expect(rangeLabel(600, 690)).toBe("10:00 – 11:30");
  });
});

describe("drag-range math", () => {
  it("dragging down includes the slot under the pointer", () => {
    expect(dragRange(600, 600)).toEqual({ start: 600, end: 615 });
    expect(dragRange(602, 689)).toEqual({ start: 600, end: 690 });
  });
  it("dragging up selects from the pointer to the end of the anchor slot", () => {
    expect(dragRange(605, 541)).toEqual({ start: 540, end: 615 });
  });
  it("is clamped to the day", () => {
    expect(dragRange(1430, 1500)).toEqual({ start: 1425, end: 1440 });
    expect(dragRange(10, -30)).toEqual({ start: 0, end: 15 });
  });
  it("a click creates a 1h block on the half-hour clicked, kept inside the day", () => {
    expect(clickRange(625)).toEqual({ start: 600, end: 660 });
    expect(clickRange(655)).toEqual({ start: 630, end: 690 });
    expect(clickRange(1435)).toEqual({ start: 1410, end: 1440 });
    expect(clickRange(625, 30)).toEqual({ start: 600, end: 630 });
  });
  it("distinguishes clicks from drags", () => {
    expect(isDrag(2, 2)).toBe(false);
    expect(isDrag(0, 4)).toBe(true);
    expect(isDrag(5, 5, 8)).toBe(false);
  });
});

describe("overlap column layout", () => {
  const ev = (id: string, start: number, end: number) => ({ id, start, end });
  const byId = (xs: ReturnType<typeof layoutColumns<ReturnType<typeof ev>>>) =>
    Object.fromEntries(xs.map((p) => [p.item.id, { col: p.col, cols: p.cols, span: p.span }]));

  it("non-overlapping events each get the full width", () => {
    const out = byId(layoutColumns([ev("a", 540, 600), ev("b", 600, 660)]));
    expect(out).toEqual({ a: { col: 0, cols: 1, span: 1 }, b: { col: 0, cols: 1, span: 1 } });
  });
  it("overlapping events sit side by side", () => {
    const out = byId(layoutColumns([ev("a", 540, 660), ev("b", 600, 720)]));
    expect(out.a).toEqual({ col: 0, cols: 2, span: 1 });
    expect(out.b).toEqual({ col: 1, cols: 2, span: 1 });
  });
  it("reuses freed columns and widens into free space", () => {
    // a: 9-12 (long), b: 9-10, c: 10-11 → b and c share column 1; d 11:30-12 can widen
    const out = byId(layoutColumns([ev("b", 540, 600), ev("a", 540, 720), ev("c", 600, 660), ev("d", 690, 720)]));
    expect(out.a).toEqual({ col: 0, cols: 2, span: 1 });
    expect(out.b).toEqual({ col: 1, cols: 2, span: 1 });
    expect(out.c).toEqual({ col: 1, cols: 2, span: 1 });
    expect(out.d).toEqual({ col: 1, cols: 2, span: 1 });
  });
  it("an event spans over columns that are free for its whole duration", () => {
    // a 9-10, b 9-9:30, c 9-9:30 → 3 cols; d 9:30-10 lands in col 1 and can widen over col 2
    const out = byId(layoutColumns([ev("a", 540, 600), ev("b", 540, 570), ev("c", 540, 570), ev("d", 570, 600)]));
    expect(out.a?.cols).toBe(3);
    expect(out.d).toEqual({ col: 1, cols: 3, span: 2 });
  });
  it("very short events overlap by their visual height", () => {
    const out = byId(layoutColumns([ev("a", 600, 605), ev("b", 610, 640)]));
    expect(out.a?.cols).toBe(2);
  });
  it("keeps separate clusters independent", () => {
    const out = byId(layoutColumns([ev("a", 540, 600), ev("b", 550, 600), ev("c", 700, 760)]));
    expect(out.c).toEqual({ col: 0, cols: 1, span: 1 });
  });
});

describe("day segments", () => {
  const day = local(2026, 12, 1);
  it("clips multi-day events to the day", () => {
    expect(daySegment(local(2026, 11, 30, 22), local(2026, 12, 1, 2), day)).toEqual({ start: 0, end: 120, startsBefore: true, endsAfter: false });
    expect(daySegment(local(2026, 12, 1, 23), local(2026, 12, 2, 1), day)).toEqual({ start: 1380, end: 1440, startsBefore: false, endsAfter: true });
  });
  it("an event ending exactly at midnight stays on its day only", () => {
    expect(daySegment(local(2026, 12, 1, 23), local(2026, 12, 2, 0), day)).toEqual({ start: 1380, end: 1440, startsBefore: false, endsAfter: false });
    expect(daySegment(local(2026, 12, 1, 23), local(2026, 12, 2, 0), local(2026, 12, 2))).toBeNull();
  });
  it("handles zero-length events and other days", () => {
    expect(daySegment(local(2026, 12, 1, 9), local(2026, 12, 1, 9), day)).toMatchObject({ start: 540, end: 540 });
    expect(daySegment(local(2026, 12, 2, 9), local(2026, 12, 2, 10), day)).toBeNull();
  });
});

describe("move and resize", () => {
  const s = local(2026, 12, 1, 10, 0);
  const e = local(2026, 12, 1, 11, 30);
  it("moves by snapped minutes and keeps the duration", () => {
    const r = moveBy(s, e, 45, 0);
    expect(r.start).toEqual(local(2026, 12, 1, 10, 45));
    expect(r.end).toEqual(local(2026, 12, 1, 12, 15));
  });
  it("moves across days in week view", () => {
    const r = moveBy(s, e, -60, 2);
    expect(r.start).toEqual(local(2026, 12, 3, 9, 0));
    expect(r.end).toEqual(local(2026, 12, 3, 10, 30));
  });
  it("snaps an off-grid start onto the grid when moved", () => {
    const r = moveBy(local(2026, 12, 1, 10, 7), local(2026, 12, 1, 10, 37), 15, 0);
    expect(r.start).toEqual(local(2026, 12, 1, 10, 15));
  });
  it("is a no-op without a delta", () => {
    expect(moveBy(s, e, 0, 0)).toEqual({ start: s, end: e });
  });
  it("resizes the end, snapped, never shorter than one step", () => {
    expect(resizeEnd(s, e, 30)).toEqual(local(2026, 12, 1, 12, 0));
    expect(resizeEnd(s, e, -300)).toEqual(local(2026, 12, 1, 10, 15));
    expect(resizeEnd(s, local(2026, 12, 1, 10, 50), 15)).toEqual(local(2026, 12, 1, 11, 0));
  });
  it("minuteOfDay/atMinute round-trip and roll over", () => {
    expect(minuteOfDay(local(2026, 12, 1, 13, 45))).toBe(825);
    expect(atMinute(local(2026, 12, 1), 1440 + 30)).toEqual(local(2026, 12, 2, 0, 30));
  });
});

describe("keyboard slot navigation", () => {
  it("moves within bounds", () => {
    expect(moveSlot({ day: 0, slot: 0 }, "ArrowUp", 7)).toEqual({ day: 0, slot: 0 });
    expect(moveSlot({ day: 0, slot: 0 }, "ArrowDown", 7)).toEqual({ day: 0, slot: 1 });
    expect(moveSlot({ day: 6, slot: 5 }, "ArrowRight", 7)).toEqual({ day: 6, slot: 5 });
    expect(moveSlot({ day: 3, slot: 5 }, "ArrowLeft", 7)).toEqual({ day: 2, slot: 5 });
    expect(moveSlot({ day: 0, slot: 46 }, "PageDown", 1)).toEqual({ day: 0, slot: 47 });
    expect(moveSlot({ day: 0, slot: 10 }, "End", 1)).toEqual({ day: 0, slot: 47 });
    expect(moveSlot({ day: 0, slot: 10 }, "x", 1)).toBeNull();
  });
  it("opens around 8am, or two hours before now when today is visible", () => {
    expect(initialScrollMinutes(false, local(2026, 12, 1, 15))).toBe(450);
    expect(initialScrollMinutes(true, local(2026, 12, 1, 15))).toBe(780);
    expect(initialScrollMinutes(true, local(2026, 12, 1, 1))).toBe(0);
  });
});

describe("views", () => {
  const anchor = local(2026, 12, 2); // a Wednesday
  it("parses views with a fallback", () => {
    expect(parseView("day")).toBe("day");
    expect(parseView("4days")).toBe("4days");
    expect(parseView("nope")).toBe("month");
    expect(parseView(null, "day")).toBe("day");
  });
  it("computes ranges and steps for the grid views", () => {
    expect(rangeFor("day", anchor)).toEqual({ start: local(2026, 12, 2), end: local(2026, 12, 3) });
    expect(rangeFor("4days", anchor)).toEqual({ start: local(2026, 12, 2), end: local(2026, 12, 6) });
    expect(rangeFor("week", anchor).start).toEqual(local(2026, 11, 30));
    expect(step("day", anchor, -1)).toEqual(local(2026, 12, 1));
    expect(step("4days", anchor, 1)).toEqual(local(2026, 12, 6));
    expect(titleFor("day", anchor)).toBe("Wednesday, 2 December 2026");
    expect(titleFor("week", anchor)).toBe("30 Nov – 6 Dec 2026");
  });
});
