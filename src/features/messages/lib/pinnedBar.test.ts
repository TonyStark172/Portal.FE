import { afterEach, describe, expect, test, vi } from "vitest";
import { forgetStalePinnedBarHide, hidePinnedBar, isPinnedBarHidden, pinIndexAt, pinnedSignature } from "./pinnedBar";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the pin the bar is about", () => {
  test("is the nearest pin at or above the message at the bottom of the view, else the oldest", () => {
    const pins = [40, 25, 10];
    expect(pinIndexAt(pins, 45)).toBe(0);
    expect(pinIndexAt(pins, 40)).toBe(0);
    expect(pinIndexAt(pins, 39)).toBe(1);
    expect(pinIndexAt(pins, 10)).toBe(2);
    expect(pinIndexAt(pins, 3)).toBe(2);
    expect(pinIndexAt(pins, Number.POSITIVE_INFINITY)).toBe(0);
    expect(pinIndexAt([], 5)).toBe(-1);
  });
});

describe("the pinned bar hidden by someone who may not unpin", () => {
  test("stays hidden while the pins are the same, in whatever order they are listed", () => {
    expect(isPinnedBarHidden(1, 7, [30, 12, 5])).toBe(false);
    hidePinnedBar(1, 7, [30, 12, 5]);
    expect(isPinnedBarHidden(1, 7, [30, 12, 5])).toBe(true);
    expect(isPinnedBarHidden(1, 7, [5, 30, 12])).toBe(true);
    expect(pinnedSignature([30, 12, 5])).toBe("5,12,30");
  });

  test("comes back when a message is pinned or one is unpinned", () => {
    hidePinnedBar(1, 7, [30, 12]);
    expect(isPinnedBarHidden(1, 7, [41, 30, 12])).toBe(false);
    expect(isPinnedBarHidden(1, 7, [30])).toBe(false);
    // An older message pinned: the newest is the same, the pins are not.
    expect(isPinnedBarHidden(1, 7, [30, 12, 3])).toBe(false);
  });

  test("belongs to one conversation of one user", () => {
    hidePinnedBar(1, 7, [30]);
    expect(isPinnedBarHidden(1, 8, [30])).toBe(false);
    expect(isPinnedBarHidden(2, 7, [30])).toBe(false);
  });

  test("is forgotten once the pins change, so going back to the same pins later shows the bar", () => {
    hidePinnedBar(1, 7, [30, 12]);
    forgetStalePinnedBarHide(1, 7, [30, 12]);
    expect(isPinnedBarHidden(1, 7, [30, 12])).toBe(true);
    // 41 pinned, then unpinned again.
    forgetStalePinnedBarHide(1, 7, [41, 30, 12]);
    expect(localStorage.length).toBe(0);
    expect(isPinnedBarHidden(1, 7, [30, 12])).toBe(false);
  });

  test("has nothing to hide without pins, and ignores what it cannot read or keep", () => {
    hidePinnedBar(1, 7, []);
    expect(localStorage.length).toBe(0);
    expect(isPinnedBarHidden(1, 7, [])).toBe(false);

    localStorage.setItem("portal.pinnedBarHidden.1.7", "{not json");
    expect(isPinnedBarHidden(1, 7, [30])).toBe(false);

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => hidePinnedBar(1, 8, [30])).not.toThrow();
    expect(isPinnedBarHidden(1, 8, [30])).toBe(false);
  });
});
