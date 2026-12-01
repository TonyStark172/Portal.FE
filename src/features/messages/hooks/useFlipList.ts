"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

const SLIDE_MS = 180;
/** Less than this is no move: layout rounding, not a row changing place. */
const EPSILON_PX = 0.5;

/** One query for every list, read when a list changes, so a change of the setting counts from the next move. */
let reducedMotionQuery: MediaQueryList | undefined;
function prefersReducedMotion(): boolean {
  reducedMotionQuery ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return reducedMotionQuery.matches;
}

/** How far a row that is still sliding is drawn from where it is laid out, down the list. */
function slideOffset(row: HTMLElement, slide: Animation | undefined): number {
  if (!slide || slide.playState === "idle" || slide.playState === "finished") return 0;
  const transform = getComputedStyle(row).transform;
  return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
}

/**
 * Slides the rows of a list to their new places when their order changes (FLIP): after each commit, before the browser
 * paints, each row's place is compared with where it was laid out at the previous commit, and a row that moved is drawn
 * from where it was back to where it is now, by a transform only (no layout is animated). The rows are the list's
 * children that have a `data-flip-key` attribute, the same key for the same row from one commit to the next.
 *
 * Nothing slides on the first commit, for a row that is new, when every row kept moved by the same amount (rows added
 * or removed above them all), when `resetKey` changed (the list was replaced, e.g. other search results), or when the
 * user prefers reduced motion. A row that moves again while sliding starts from where it is drawn, so it never jumps.
 */
export function useFlipList(listRef: RefObject<HTMLElement | null>, resetKey?: unknown): void {
  // Where each row was laid out at the previous commit, from the top of the list, so scrolling does not count as moving.
  const laidOut = useRef(new Map<string, number>());
  const slides = useRef(new Map<string, Animation>());
  const lastResetKey = useRef(resetKey);

  useLayoutEffect(() => {
    const list = listRef.current;
    const before = laidOut.current;
    const reset = !Object.is(lastResetKey.current, resetKey);
    lastResetKey.current = resetKey;

    // Read everything first, then write, so the layout is computed once.
    const origin = list?.getBoundingClientRect().top ?? 0;
    const rows = list ? Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-flip-key]")) : [];
    const now = new Map<string, number>();
    const kept: { row: HTMLElement; key: string; shift: number; offset: number }[] = [];
    for (const row of rows) {
      const key = row.dataset.flipKey!;
      const offset = slideOffset(row, slides.current.get(key));
      const top = row.getBoundingClientRect().top - origin - offset;
      now.set(key, top);
      const was = before.get(key);
      if (was !== undefined) kept.push({ row, key, shift: was - top, offset });
    }
    laidOut.current = now;
    for (const key of slides.current.keys()) if (!now.has(key)) slides.current.delete(key);

    if (reset) {
      slides.current.forEach((slide) => slide.cancel());
      slides.current.clear();
      return;
    }
    const moved = kept.filter(({ shift }) => Math.abs(shift) >= EPSILON_PX);
    if (moved.length === 0 || prefersReducedMotion()) return;
    if (kept.every(({ shift }) => Math.abs(shift - kept[0].shift) < EPSILON_PX)) return;

    for (const { row, key, shift, offset } of moved) {
      slides.current.get(key)?.cancel();
      slides.current.delete(key);
      const from = Math.round((shift + offset) * 100) / 100;
      if (Math.abs(from) < EPSILON_PX) continue;
      const slide = row.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: "ease-out" });
      slides.current.set(key, slide);
      // A row rising (one that just had activity) passes over the others: it is drawn above them, on the panel's own
      // background, so their texts do not show through it on the way.
      if (from > 0) {
        Object.assign(row.style, { position: "relative", zIndex: "1", background: "var(--background)", borderRadius: "0.75rem" });
        const settle = () => Object.assign(row.style, { position: "", zIndex: "", background: "", borderRadius: "" });
        slide.addEventListener("finish", settle);
        slide.addEventListener("cancel", settle);
      }
    }
  });
}
