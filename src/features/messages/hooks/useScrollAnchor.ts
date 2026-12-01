"use client";

import { useEffect, useLayoutEffect, useRef, useState, type DependencyList, type RefObject } from "react";

/** What marks a message's row, with its id. */
const ROW = "[data-message-id]";
/** How close (px) to the bottom of a column-reverse list counts as at it. */
const AT_BOTTOM = 2;

type Anchor = { id: string; element: HTMLElement; top: number; scrollTop: number };
type Settings = { stickToBottom: boolean; paused?: RefObject<boolean> };

/**
 * The rows that are at least partly in view of `scroller`, top to bottom. `rows` are in document order, which is either
 * top to bottom or bottom to top (a newest-first list in a column-reverse scroller): each end is found by halving, so
 * a few thousand rows cost a dozen measurements.
 */
export function rowsInView(scroller: HTMLElement, rows: HTMLElement[]): HTMLElement[] {
  const count = rows.length;
  if (count === 0) return [];
  const view = scroller.getBoundingClientRect();
  const viewTop = view.top + scroller.clientTop;
  const viewBottom = viewTop + scroller.clientHeight;
  const downwards = count === 1 || rows[0].getBoundingClientRect().top <= rows[count - 1].getBoundingClientRect().top;
  // The i-th row from the top.
  const at = (i: number) => rows[downwards ? i : count - 1 - i];
  // The first row from the top that ends below the top of the view…
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at(middle).getBoundingClientRect().bottom > viewTop) high = middle;
    else low = middle + 1;
  }
  const first = low;
  // …and the first after it that starts at or below its bottom.
  high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at(middle).getBoundingClientRect().top >= viewBottom) high = middle;
    else low = middle + 1;
  }
  const visible: HTMLElement[] = [];
  for (let i = first; i < low; i++) visible.push(at(i));
  return visible;
}

/** The DOM side of useScrollAnchor: what is remembered, and the measuring and scrolling. */
class Anchoring {
  private rows: HTMLElement[] = [];
  private anchor: Anchor | null = null;

  constructor(
    private readonly scroller: RefObject<HTMLElement | null>,
    private readonly list: RefObject<HTMLElement | null>,
    private readonly settings: RefObject<Settings>,
  ) {}

  readRows = () => {
    this.rows = this.list.current ? Array.from(this.list.current.querySelectorAll<HTMLElement>(ROW)) : [];
  };

  /** The rows in view, top to bottom. */
  visible = (): HTMLElement[] => {
    const box = this.scroller.current;
    if (!box) return [];
    const rows = this.rows;
    if (rows.length === 0 || !rows[0].isConnected || !rows[rows.length - 1].isConnected) this.readRows();
    return rowsInView(box, this.rows);
  };

  private atBottom(box: HTMLElement) {
    return this.settings.current.stickToBottom && Math.abs(box.scrollTop) < AT_BOTTOM;
  }

  /** Remembers the topmost row in view where it is now (nothing at the latest messages). */
  capture = () => {
    const box = this.scroller.current;
    const first = box && !this.atBottom(box) ? this.visible()[0] : undefined;
    this.anchor = box && first
      ? {
          id: first.dataset.messageId ?? "",
          element: first,
          top: first.getBoundingClientRect().top - box.getBoundingClientRect().top,
          scrollTop: box.scrollTop,
        }
      : null;
  };

  /** Scrolls by however far the remembered row moved, other than by the reader's own scrolling since. */
  restore = () => {
    const box = this.scroller.current;
    const saved = this.anchor;
    if (box && saved && !this.settings.current.paused?.current && !this.atBottom(box)) {
      const element = saved.element.isConnected
        ? saved.element
        : this.list.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(saved.id)}"]`);
      if (element) {
        const expected = saved.top - (box.scrollTop - saved.scrollTop);
        const moved = element.getBoundingClientRect().top - box.getBoundingClientRect().top - expected;
        if (Math.abs(moved) >= 0.5) box.scrollTop += moved;
      }
    }
    this.capture();
  };

  /** Takes over from the browser's anchoring, and listens: scrolling (once a frame) and the list changing size. */
  start = () => {
    const box = this.scroller.current;
    const content = this.list.current;
    if (!box || !content) return;
    box.style.overflowAnchor = "none";
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        this.capture();
      });
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    // Anything in the list that changes its height: rows drawn for the first time, images, reactions…
    const observer = new ResizeObserver(() => {
      this.readRows();
      this.restore();
    });
    observer.observe(content);
    return () => {
      box.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  };
}

/**
 * Keeps the reader's place in a column-reverse message list while what is around it changes height: newer pages
 * loading under it in a window further back, a reaction, an edit, a poll, an image whose size was not known.
 *
 * While the reader is not at the latest messages, the topmost row in view (`[data-message-id]`, inside `list`) and its
 * distance from the top of `scroller` are remembered (on scroll, at most once a frame). After `deps` change (in a
 * layout effect, before the browser paints) and whenever `list` changes size (a ResizeObserver, also before paint), the
 * list is scrolled by however far that row moved. At the latest messages (`stickToBottom`, and the view at the bottom)
 * nothing is held: the bottom of a column-reverse list is where its scrolling starts, so it stays there by itself as
 * messages come in.
 *
 * The browser's own scroll anchoring is turned off on `scroller` (`overflow-anchor: none`): Safari has none, Chrome's
 * misses some of these cases, and where both would correct the same change the list would move twice. With this the
 * one mechanism is the same everywhere.
 *
 * While `paused` is true (a jump being animated) the list is not moved, so a smooth scroll is not cut short; the anchor
 * just follows the view.
 *
 * Returns `capture` (take the anchor again now: after scrolling the list by code, before anything measures it) and
 * `visible` (the rows in view, top to bottom).
 */
export function useScrollAnchor(
  scroller: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  options: Settings,
  deps: DependencyList,
) {
  const settings = useRef(options);
  useLayoutEffect(() => {
    settings.current = options;
  });
  const [anchoring] = useState(() => new Anchoring(scroller, list, settings));

  useEffect(() => anchoring.start(), [anchoring]);

  // The rows themselves changed (a page loaded, a message came, one was taken out).
  useLayoutEffect(() => {
    anchoring.readRows();
    anchoring.restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller says what the rows depend on
  }, deps);

  return { capture: anchoring.capture, visible: anchoring.visible };
}
