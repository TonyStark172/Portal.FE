"use client";

import { useEffect, useRef, type RefObject } from "react";

/** How much of a row has to be in view for it to count as seen (or of the view, for a row taller than it). */
export const SEEN_RATIO = 0.6;

/** Whether someone can be looking at the page: it is in front and has the focus. */
export const looking = () => document.visibilityState === "visible" && document.hasFocus();

/**
 * Marks a conversation read as far as the reader has seen it, as Telegram does: the unread rows (`unreadIds`, the
 * others' messages after the one read) are watched inside `scroller`, and a row counts as seen once most of it is in
 * view while the page is in front and focused. The newest seen is what `read` is told to mark read up to.
 *
 * One request at a time: rows seen while one is on its way are marked by one more after it, with the newest of them.
 * Nothing is ever asked for at or below what is read already (`readUpTo`, as the server last said, or as a request
 * here has since made it). A row that comes into view while the page is behind another window or tab counts once the
 * reader comes back to it, if it is still in view then.
 */
export function useReadOnSight(
  scroller: RefObject<HTMLElement | null>,
  unreadIds: number[],
  readUpTo: number,
  read: (upToMessageId: number) => Promise<unknown>,
) {
  const state = useRef({ confirmed: readUpTo, seen: 0, inView: new Set<number>(), busy: false, read });
  useEffect(() => {
    state.current.read = read;
    state.current.confirmed = Math.max(state.current.confirmed, readUpTo);
  });

  const flush = useRef(() => {
    const current = state.current;
    if (current.busy || current.seen <= current.confirmed) return;
    const target = current.seen;
    current.busy = true;
    current
      .read(target)
      .then(
        () => {
          current.confirmed = Math.max(current.confirmed, target);
          current.busy = false;
          // Newer rows seen meanwhile.
          flush.current();
        },
        () => {
          // Tried again when something else is seen, or the reader comes back to the page.
          current.busy = false;
        },
      );
  });

  /** What is in view now counts as seen, if someone is looking. */
  const take = useRef(() => {
    const current = state.current;
    if (!looking()) return;
    for (const id of current.inView) current.seen = Math.max(current.seen, id);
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

  const watched = unreadIds.join(",");
  useEffect(() => {
    const root = scroller.current;
    const inView = state.current.inView;
    inView.clear();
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
      if (Number(id) <= state.current.confirmed) continue;
      const row = root.querySelector(`[data-message-id="${id}"]`);
      if (row) observer.observe(row);
    }
    return () => observer.disconnect();
  }, [scroller, watched]);
}
