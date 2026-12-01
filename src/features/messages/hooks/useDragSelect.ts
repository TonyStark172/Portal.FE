"use client";

import { useEffect, useRef, type RefObject } from "react";
import { swallowNextClick } from "./useLongPress";

/** How near the thread's top or bottom edge (px) a drag scrolls it on, faster the nearer. */
export const DRAG_SCROLL_EDGE = 48;
/** How far the thread scrolls in a frame (px) with the pointer at (or past) its edge. */
const DRAG_SCROLL_MAX = 18;

/** A message's row, as MessageItem draws it. */
const ROW = ".message-row[data-message-id]";
/**
 * Where pressing does not start a drag while nothing is selected: the message itself (its text is selected by a drag
 * from there), and whatever answers a press of its own.
 */
const NOT_EMPTY = "[data-message-content], a, button, input, textarea, select, img, video, audio, label, [role=button], [data-reaction]";

export type DragSelectOptions = {
  /**
   * Whether the message `id` is selected, or undefined when it cannot be (a line about the group, one on its way, one
   * not loaded). Read as the drag goes, so it may change meanwhile.
   */
  stateOf: (id: number) => boolean | undefined;
  /** Whether messages are being selected now. */
  selecting: () => boolean;
  /**
   * The drag reached `to`: every message from `from` (where it began) to it is to be selected (`select`) or not. `first`:
   * the drag has just begun (it left the message it began on).
   */
  onDrag: (from: number, to: number, select: boolean, first: boolean) => void;
};

/**
 * Selecting messages by dragging the mouse over them, as Telegram's (see docs/research/tweb-multi-select-messages.md):
 * a drag from one message onto others selects every message it passes over, live, or deselects them when the one it
 * began on was selected. While messages are selected it begins on any of them; otherwise only from a message's empty
 * room (beside its bubble, not on its text, where a drag selects text), and only once it leaves that message for
 * another, so a drag that stays in one is the browser's. Near the thread's top or bottom edge the thread scrolls on.
 * The click that ends a drag does nothing. Mouse only: a touch scrolls (a long touch selects, see MessageItem).
 */
export function useDragSelect(scroller: RefObject<HTMLElement | null>, options: DragSelectOptions) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    const rowAt = (box: HTMLElement, x: number, y: number): number | null => {
      const rect = box.getBoundingClientRect();
      // Held inside the thread (its padding and scrollbar left out), so a pointer past its edge still finds the row there.
      const px = Math.min(Math.max(x, rect.left + 16), rect.right - 16);
      const py = Math.min(Math.max(y, rect.top + 1), rect.bottom - 1);
      const row = document.elementFromPoint(px, py)?.closest<HTMLElement>(ROW);
      if (!row || !box.contains(row)) return null;
      const id = Number(row.dataset.messageId);
      return Number.isFinite(id) ? id : null;
    };

    const onMouseDown = (down: MouseEvent) => {
      // Looked up at each press: the thread may be drawn after this (once it has loaded, or loaded again).
      const box = scroller.current;
      if (!box) return;
      if (down.button !== 0 || down.shiftKey || down.ctrlKey || down.metaKey || down.altKey || down.detail > 1) return;
      const target = down.target as Element | null;
      const row = target?.closest<HTMLElement>(ROW);
      if (!target || !row || !box.contains(row)) return;
      const from = Number(row.dataset.messageId);
      const state = latest.current.stateOf(from);
      if (state === undefined) return;
      if (!latest.current.selecting() && target.closest(NOT_EMPTY)) return;

      const select = !state;
      let begun = false;
      let last = from;
      let x = down.clientX;
      let y = down.clientY;
      let frame = 0;

      const reach = () => {
        const id = rowAt(box, x, y);
        if (id === null || id === last || (!begun && id === from)) return;
        if (latest.current.stateOf(id) === undefined) return;
        const first = !begun;
        if (first) {
          begun = true;
          // What the browser had begun to select as text gives way to the messages.
          window.getSelection()?.removeAllRanges();
          document.body.style.userSelect = "none";
          frame = requestAnimationFrame(scroll);
        }
        latest.current.onDrag(from, id, select, first);
        last = id;
      };

      // Scrolls on while the pointer is near (or past) the thread's top or bottom edge, and reaches what comes in.
      const scroll = () => {
        const rect = box.getBoundingClientRect();
        const intoTop = rect.top + DRAG_SCROLL_EDGE - y;
        const intoBottom = y - (rect.bottom - DRAG_SCROLL_EDGE);
        const into = Math.max(intoTop, intoBottom);
        if (into > 0) {
          const step = Math.ceil(Math.min(into / DRAG_SCROLL_EDGE, 1) * DRAG_SCROLL_MAX);
          box.scrollBy({ top: intoTop > 0 ? -step : step });
          reach();
        }
        frame = requestAnimationFrame(scroll);
      };

      const onMove = (move: MouseEvent) => {
        if (move.buttons === 0) {
          end();
          return;
        }
        x = move.clientX;
        y = move.clientY;
        reach();
      };
      const onScroll = () => reach();
      const end = () => {
        cancelAnimationFrame(frame);
        document.removeEventListener("mousemove", onMove, true);
        document.removeEventListener("mouseup", end, true);
        window.removeEventListener("blur", end);
        box.removeEventListener("scroll", onScroll);
        if (!begun) return;
        document.body.style.userSelect = "";
        window.getSelection()?.removeAllRanges();
        swallowNextClick();
      };
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("mouseup", end, true);
      window.addEventListener("blur", end);
      box.addEventListener("scroll", onScroll, { passive: true });
    };

    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [scroller]);
}
