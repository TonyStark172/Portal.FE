"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { looking, SEEN_RATIO } from "./useReadOnSight";

/**
 * Tells `see` which of the rows `ids` (messages of the reader's with reactions new to them) the reader has seen, as
 * Telegram marks reactions read: the rows are watched inside `scroller` the way useReadOnSight watches unread ones, and
 * one counts as seen once most of it is in view while the page is in front and focused.
 *
 * One request at a time, with every row seen so far: rows seen while one is on its way go in one more after it. A row is
 * asked about once; after a refusal it is asked about again when it is next seen, or the reader comes back to the page.
 *
 * Returns a way to look again at what is in view now: after a jump to a row that was in view already (nothing for the
 * watcher to report), it still counts as seen.
 */
export function useSeenOnSight(
  scroller: RefObject<HTMLElement | null>,
  ids: number[],
  see: (messageIds: number[]) => Promise<unknown>,
) {
  const state = useRef({ inView: new Set<number>(), waiting: new Set<number>(), done: new Set<number>(), busy: false, see });
  useEffect(() => {
    state.current.see = see;
  });

  const flush = useRef(() => {
    const current = state.current;
    if (current.busy || current.waiting.size === 0) return;
    const batch = [...current.waiting];
    current.waiting.clear();
    for (const id of batch) current.done.add(id);
    current.busy = true;
    current.see(batch).then(
      () => {
        current.busy = false;
        flush.current();
      },
      () => {
        // Asked about again when seen again.
        for (const id of batch) current.done.delete(id);
        current.busy = false;
      },
    );
  });

  /** What is in view now counts as seen, if someone is looking. */
  const take = useRef(() => {
    const current = state.current;
    if (!looking()) return;
    for (const id of current.inView) if (!current.done.has(id)) current.waiting.add(id);
    flush.current();
  });

  useEffect(() => {
    const again = () => take.current();
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, []);

  const watched = ids.join(",");
  useEffect(() => {
    const root = scroller.current;
    const { inView, done } = state.current;
    inView.clear();
    // A row no longer listed was seen as far as the server knows: should someone react to it anew, it is asked about again.
    const listed = new Set(watched.split(",").map(Number));
    if (!state.current.busy) for (const id of done) if (!listed.has(id)) done.delete(id);
    if (!root || watched === "") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = Number((entry.target as HTMLElement).dataset.messageId);
          const tall = entry.rootBounds !== null && entry.intersectionRect.height >= SEEN_RATIO * entry.rootBounds.height;
          if (entry.isIntersecting && (entry.intersectionRatio >= SEEN_RATIO || tall)) inView.add(id);
          else inView.delete(id);
        }
        take.current();
      },
      { root, threshold: [0, SEEN_RATIO, 1] },
    );
    for (const id of watched.split(",")) {
      if (done.has(Number(id))) continue;
      const row = root.querySelector(`[data-message-id="${id}"]`);
      if (row) observer.observe(row);
    }
    return () => observer.disconnect();
  }, [scroller, watched]);

  return useCallback(() => take.current(), []);
}
