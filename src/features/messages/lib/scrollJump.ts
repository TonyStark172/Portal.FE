/**
 * The longest stretch (px) a scroll of the thread is animated over (a jump to a message, the way down to the latest):
 * from further away it first jumps the rest at once, so the reader sees where they land rather than a long blur.
 */
export const MAX_SMOOTH_DISTANCE = 1500;
/** How long an animated scroll takes: the shortest, and what the longest (MAX_SMOOTH_DISTANCE) adds to it (ms). */
const MIN_SCROLL_MS = 250;
const EXTRA_SCROLL_MS = 350;
/** From how far (px) the scroll slows down more sharply at its end. */
const LONG_SCROLL = 500;

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** How long (ms) an animated scroll over `distance` px takes: 250 ms close by, up to 600 ms over the longest stretch. */
export function scrollDuration(distance: number): number {
  return MIN_SCROLL_MS + (Math.min(Math.abs(distance), MAX_SMOOTH_DISTANCE) / MAX_SMOOTH_DISTANCE) * EXTRA_SCROLL_MS;
}

/** How far along (0 to 1) a scroll is at `t` (0 to 1) of its time: fast at first, settling at the end. */
const easeOut = (t: number, long: boolean) => 1 - (1 - t) ** (long ? 5 : 3.5);

/** How far `scroller` can scroll, as scrollTop goes: a column-reverse list runs from minus its height to 0 (the end). */
function scrollRange(scroller: HTMLElement): { min: number; max: number; end: number } {
  const room = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  return getComputedStyle(scroller).flexDirection === "column-reverse"
    ? { min: -room, max: 0, end: 0 }
    : { min: 0, max: room, end: room };
}

/** `delta` cut to what `scroller` can still move by from where it is. */
function within(scroller: HTMLElement, delta: number): number {
  const { min, max } = scrollRange(scroller);
  return Math.min(max, Math.max(min, scroller.scrollTop + delta)) - scroller.scrollTop;
}

/** What the reader does that takes a scroll over from an animation. */
const READER_SCROLLS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Scrolls `scroller` by `delta` px, animated over scrollDuration(delta). Resolves true once it is there, false when
 * `signal` aborts it or the reader takes over (a wheel, a touch, a press on the list or a key).
 */
function animateBy(scroller: HTMLElement, delta: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const from = scroller.scrollTop;
    const duration = scrollDuration(delta);
    const long = Math.abs(delta) >= LONG_SCROLL;
    const start = performance.now();
    let frame = 0;
    const done = (value: boolean) => {
      cancelAnimationFrame(frame);
      signal?.removeEventListener("abort", stop);
      for (const type of READER_SCROLLS) scroller.removeEventListener(type, stop);
      resolve(value);
    };
    const stop = () => done(false);
    signal?.addEventListener("abort", stop);
    for (const type of READER_SCROLLS) scroller.addEventListener(type, stop, { passive: true });
    const step = (time: number) => {
      const t = Math.min(1, (time - start) / duration);
      scroller.scrollTop = from + delta * easeOut(t, long);
      if (t >= 1) done(true);
      else frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  });
}

/**
 * Scrolls `scroller` by what `rest()` measures, animated over MAX_SMOOTH_DISTANCE at most: from further away it first
 * jumps at once to that distance from the end of the way. Rows that came into view are drawn for the first time
 * (content-visibility) by the next frame, which may move what is aimed at: it is measured again then.
 */
async function scrollCapped(scroller: HTMLElement, rest: () => number, signal?: AbortSignal): Promise<boolean> {
  const distance = within(scroller, rest());
  if (Math.abs(distance) > MAX_SMOOTH_DISTANCE) scroller.scrollTop += distance - Math.sign(distance) * MAX_SMOOTH_DISTANCE;
  await nextFrame();
  if (signal?.aborted) return false;
  const left = within(scroller, rest());
  if (Math.abs(left) < 1) return true;
  return animateBy(scroller, left, signal);
}

/** How far (px) the middle of `target` is below the middle of `scroller`'s view; negative above it. */
export function offsetFromCentre(scroller: HTMLElement, target: HTMLElement): number {
  const view = scroller.getBoundingClientRect();
  const box = target.getBoundingClientRect();
  return box.top + box.height / 2 - (view.top + scroller.clientTop + scroller.clientHeight / 2);
}

/** How far (px) the top of `target` is below `margin` px under the top of `scroller`'s view; negative above it. */
export function offsetFromTop(scroller: HTMLElement, target: HTMLElement, margin = 0): number {
  const view = scroller.getBoundingClientRect();
  return target.getBoundingClientRect().top - (view.top + scroller.clientTop + margin);
}

type ScrollOptions = { smooth: boolean; signal?: AbortSignal };

/**
 * Brings `target` to the middle of `scroller`'s view, or (`align: "start"`) its top to `margin` px under the top of the
 * view. With `smooth` the animation never covers more than MAX_SMOOTH_DISTANCE (see scrollCapped). Resolves true once
 * the scrolling has settled (the moment to light the message up), false when `signal` aborted it (another jump took
 * over) or the reader scrolled themselves meanwhile.
 */
export async function scrollIntoPlace(
  scroller: HTMLElement,
  target: HTMLElement,
  { smooth, signal, align = "centre", margin = 0 }: ScrollOptions & { align?: "centre" | "start"; margin?: number },
): Promise<boolean> {
  if (signal?.aborted) return false;
  const offset = () => (align === "start" ? offsetFromTop(scroller, target, margin) : offsetFromCentre(scroller, target));
  if (!smooth) {
    scroller.scrollTop += offset();
    return true;
  }
  if (!(await scrollCapped(scroller, offset, signal))) return false;
  // Rows drawn on the way can still have pushed it out of view: then it is put in place at once.
  if (target.isConnected) {
    const off = offsetFromCentre(scroller, target);
    const half = (scroller.clientHeight + target.getBoundingClientRect().height) / 2;
    if (Math.abs(off) >= half) scroller.scrollTop += offset();
  }
  return true;
}

/** Brings `target` to the middle of `scroller`'s view (see scrollIntoPlace). */
export const scrollToCentre = (scroller: HTMLElement, target: HTMLElement, options: ScrollOptions) =>
  scrollIntoPlace(scroller, target, options);

/**
 * Scrolls `scroller` to its end (the newest messages, at the bottom), animated over MAX_SMOOTH_DISTANCE at most, as
 * scrollIntoPlace does. Resolves true once there, false when aborted or the reader took over.
 */
export async function scrollToEnd(scroller: HTMLElement, { smooth, signal }: ScrollOptions): Promise<boolean> {
  if (signal?.aborted) return false;
  const rest = () => scrollRange(scroller).end - scroller.scrollTop;
  if (!smooth) {
    scroller.scrollTop += rest();
    return true;
  }
  if (!(await scrollCapped(scroller, rest, signal))) return false;
  // Rows drawn on the way may have made the list taller: the end is where it is now.
  if (Math.abs(rest()) >= 1) scroller.scrollTop += rest();
  return true;
}
