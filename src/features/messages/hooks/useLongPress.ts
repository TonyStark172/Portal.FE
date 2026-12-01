"use client";

import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/** How long a touch is held to open a menu instead of pressing (ms), as Telegram. */
export const LONG_PRESS_MS = 500;
/** How far a finger may move (px) and still be holding still: further, it is scrolling. */
const MOVE_TOLERANCE = 10;
/** For this long after a long touch (ms), the click and the browser's own menu that follow it are not acted on. */
const AFTERMATH_MS = 1000;

export type LongPressPoint = { x: number; y: number; target: Element };

/**
 * Swallows the click that ends a gesture (a long touch, a drag), wherever it lands: what the gesture changed under it
 * (a row it selected, now with a checkbox over it) must not act on it too. Given up at the next press, so a gesture
 * that ends without a click leaves the next one alone.
 */
export function swallowNextClick() {
  const stop = () => {
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("pointerdown", stop, true);
  };
  const onClick = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  window.addEventListener("click", onClick, true);
  window.addEventListener("pointerdown", stop, true);
}

/**
 * A long touch (not a mouse: a mouse has its right click) on the element given the handlers: `onLongPress` is told
 * where, after LONG_PRESS_MS held still. The click that ends it is swallowed, and so is the browser's own menu some
 * touch browsers open on a long touch (`handled` says so to an `onContextMenu`).
 */
export function useLongPress(onLongPress: (point: LongPressPoint) => void) {
  const callback = useRef(onLongPress);
  useEffect(() => {
    callback.current = onLongPress;
  });
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const firedAt = useRef(0);
  useEffect(() => () => {
    if (press.current) clearTimeout(press.current.timer);
  }, []);

  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const recently = () => Date.now() - firedAt.current < AFTERMATH_MS;

  const handlers = {
    onPointerDown: (event: PointerEvent) => {
      cancel();
      if (event.pointerType === "mouse" || !event.isPrimary) return;
      // Not from what is drawn elsewhere but belongs to it (a popover's content, whose events come through React).
      if (!(event.currentTarget as Node).contains(event.target as Node)) return;
      const point = { x: event.clientX, y: event.clientY, target: event.target as Element };
      press.current = {
        x: event.clientX,
        y: event.clientY,
        timer: setTimeout(() => {
          press.current = null;
          firedAt.current = Date.now();
          callback.current(point);
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (event: PointerEvent) => {
      const current = press.current;
      if (current && Math.hypot(event.clientX - current.x, event.clientY - current.y) > MOVE_TOLERANCE) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClickCapture: (event: MouseEvent) => {
      if (!recently()) return;
      firedAt.current = 0;
      event.preventDefault();
      event.stopPropagation();
    },
  };

  return {
    handlers,
    /**
     * For an `onContextMenu`: whether a long touch has just opened the menu already (the browser's own menu that comes
     * with it is then not acted on). A long touch still being held gives way to the browser's menu, which opens it, and
     * its click is swallowed all the same.
     */
    handled: () => {
      if (recently()) return true;
      if (press.current) {
        cancel();
        firedAt.current = Date.now();
      }
      return false;
    },
  };
}
