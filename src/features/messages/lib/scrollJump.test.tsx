import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { MAX_SMOOTH_DISTANCE, offsetFromCentre, offsetFromTop, scrollDuration, scrollIntoPlace, scrollToCentre, scrollToEnd } from "./scrollJump";

/** 200 rows of 50px, newest first, in a 300px column-reverse scroller (the thread's layout), at its bottom. */
async function longThread() {
  await render(
    <div data-testid="scroller" style={{ height: 300, overflowY: "auto", display: "flex", flexDirection: "column-reverse" }}>
      {Array.from({ length: 200 }, (_, i) => (
        <div key={i} id={`row-${200 - i}`} style={{ height: 50, flexShrink: 0 }}>{200 - i}</div>
      ))}
    </div>,
  );
  const scroller = document.querySelector<HTMLElement>("[data-testid=scroller]")!;
  return { scroller, row: (id: number) => document.getElementById(`row-${id}`)! };
}

describe("a jump to a message", () => {
  test("from far away jumps most of the way at once and animates only the last stretch, then says it has settled", async () => {
    const { scroller, row } = await longThread();
    const positions: number[] = [];
    scroller.addEventListener("scroll", () => positions.push(scroller.scrollTop));
    const settled = await scrollToCentre(scroller, row(20), { smooth: true });

    expect(settled).toBe(true);
    expect(Math.abs(offsetFromCentre(scroller, row(20)))).toBeLessThan(1);
    // The first position seen is already within the animated stretch of the end.
    const end = positions.at(-1)!;
    expect(Math.abs(positions[0] - end)).toBeLessThanOrEqual(MAX_SMOOTH_DISTANCE + 1);
    expect(positions.length).toBeGreaterThan(2);
  });

  test("close by is animated all the way", async () => {
    const { scroller, row } = await longThread();
    const positions: number[] = [];
    scroller.addEventListener("scroll", () => positions.push(scroller.scrollTop));

    await scrollToCentre(scroller, row(180), { smooth: true });
    expect(Math.abs(offsetFromCentre(scroller, row(180)))).toBeLessThan(1);
    expect(positions.length).toBeGreaterThan(2);
    expect(Math.abs(positions[0])).toBeLessThan(500);
  });

  test("without motion is one jump, settled at once", async () => {
    const { scroller, row } = await longThread();
    const settled = await scrollToCentre(scroller, row(20), { smooth: false });
    expect(settled).toBe(true);
    expect(Math.abs(offsetFromCentre(scroller, row(20)))).toBeLessThan(1);
  });

  test("that cannot move (already there, or at the end of the list) settles without waiting", async () => {
    const { scroller, row } = await longThread();
    const started = performance.now();
    // The newest row cannot come to the middle: the list ends under it.
    expect(await scrollToCentre(scroller, row(200), { smooth: true })).toBe(true);
    // A few frames, not the second the fallback waits for a scrollend that never comes.
    expect(performance.now() - started).toBeLessThan(900);
  });

  test("to the top of the view lands the message there, under the margin asked for", async () => {
    const { scroller, row } = await longThread();
    expect(await scrollIntoPlace(scroller, row(150), { smooth: true, align: "start", margin: 40 })).toBe(true);
    expect(Math.abs(offsetFromTop(scroller, row(150), 40))).toBeLessThan(1);
  });

  test("is taken over by the reader's wheel", async () => {
    const { scroller, row } = await longThread();
    const jump = scrollToCentre(scroller, row(100), { smooth: true });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    expect(await jump).toBe(false);
  });

  test("given up for another one says so", async () => {
    const { scroller, row } = await longThread();
    const control = new AbortController();
    const first = scrollToCentre(scroller, row(100), { smooth: true, signal: control.signal });
    control.abort();
    expect(await first).toBe(false);
  });
});

describe("the way down to the end of a thread", () => {
  test("from far away jumps to the last stretch at once, then animates it", async () => {
    const { scroller } = await longThread();
    scroller.scrollTop = -(scroller.scrollHeight - scroller.clientHeight);
    const positions: number[] = [];
    scroller.addEventListener("scroll", () => positions.push(scroller.scrollTop));

    const started = performance.now();
    expect(await scrollToEnd(scroller, { smooth: true })).toBe(true);
    expect(scroller.scrollTop).toBe(0);
    expect(Math.abs(positions[0])).toBeLessThanOrEqual(MAX_SMOOTH_DISTANCE + 1);
    expect(positions.length).toBeGreaterThan(2);
    // About 600 ms over the longest stretch, with a frame or two either side.
    expect(performance.now() - started).toBeLessThan(scrollDuration(MAX_SMOOTH_DISTANCE) + 300);
  });

  test("without motion is one jump", async () => {
    const { scroller } = await longThread();
    scroller.scrollTop = -3000;
    expect(await scrollToEnd(scroller, { smooth: false })).toBe(true);
    expect(scroller.scrollTop).toBe(0);
  });

  test("takes 250 ms close by and 600 ms at most", () => {
    expect(scrollDuration(0)).toBe(250);
    expect(scrollDuration(MAX_SMOOTH_DISTANCE)).toBe(600);
    expect(scrollDuration(-10_000)).toBe(600);
  });
});
