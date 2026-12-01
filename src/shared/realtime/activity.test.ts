import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { trackActivity } from "./activity";

let focused = true;
let visible = true;
const stops: Array<() => void> = [];

beforeEach(() => {
  focused = true;
  visible = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (visible ? "visible" : "hidden"));
});

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
});

function track() {
  const changes: boolean[] = [];
  const tracker = trackActivity((active) => changes.push(active));
  stops.push(tracker.stop);
  return { changes, tracker };
}

const fire = (target: Window | Document, type: string) => target.dispatchEvent(new Event(type));

describe("when the user counts as active (as Telegram's web client decides it)", () => {
  test("a page is idle after it loads, and wakes on the first thing the user does", () => {
    const { changes, tracker } = track();
    expect(tracker.isActive()).toBe(false);
    expect(changes).toEqual([]);

    fire(window, "mousemove");
    expect(tracker.isActive()).toBe(true);
    expect(changes).toEqual([true]);

    fire(window, "mousemove"); // already active: nothing more to say
    fire(window, "keydown");
    expect(changes).toEqual([true]);
  });

  test("moving over a page whose window has not the focus does not wake it", () => {
    focused = false;
    const { changes, tracker } = track();
    fire(window, "mousemove");
    expect(tracker.isActive()).toBe(false);
    expect(changes).toEqual([]);
  });

  test("losing the focus makes it idle at once, getting it back makes it active again", () => {
    const { changes } = track();
    fire(window, "mousemove");

    focused = false;
    fire(window, "blur");
    focused = true;
    fire(window, "focus");

    expect(changes).toEqual([true, false, true]);
  });

  test("a hidden tab is idle, a tab shown again with the focus is active", () => {
    const { changes } = track();
    fire(window, "mousemove");

    visible = false;
    fire(document, "visibilitychange");
    visible = true;
    fire(document, "visibilitychange");

    expect(changes).toEqual([true, false, true]);
  });

  test("a page going away says it is idle", () => {
    const { changes } = track();
    fire(window, "mousemove");
    fire(window, "pagehide");
    expect(changes).toEqual([true, false]);
  });

  test("stopping ends the listening", () => {
    const { changes, tracker } = track();
    tracker.stop();
    fire(window, "mousemove");
    expect(changes).toEqual([]);
  });
});
