"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { clampView, DOUBLE_TAP_SCALE, IDENTITY, zoomAround, type Size, type View } from "../lib/mediaViewer";

/** How far (px) a pointer has to move for a press to become a drag rather than a tap. */
const DRAG_PX = 6;
/** How far (px) an image has to be swiped sideways to show the next one (or less, on a narrow screen). */
const SWIPE_PX = 80;
/** How far (px) an image has to be dragged down (or up) to close the viewer. */
const DISMISS_PX = 120;
/** Two taps within this time (ms) and distance (px) are a double tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;

type Point = { x: number; y: number };
type Gesture = {
  kind: "press" | "pan" | "pinch" | "swipe" | "dismiss";
  /** Where the pointer (or, pinching, the middle of the two) started. */
  start: Point;
  view: View;
  /** Pinching: how far apart the two pointers started. */
  distance: number;
  onImage: boolean;
  pointerType: string;
};

type Options = {
  /** The size the image is drawn at unzoomed, the size of the screen, and how far it may be zoomed. */
  fitted: Size;
  stage: Size;
  max: number;
  /** The element that is the image: a tap elsewhere closes the viewer. */
  image: RefObject<HTMLElement | null>;
  hasPrevious: boolean;
  hasNext: boolean;
  /** A swipe sideways (unzoomed): -1 for the image before, 1 for the one after. */
  onSwipe: (step: -1 | 1) => void;
  /** Dragged far enough down (or up), unzoomed, or tapped beside the image. */
  onDismiss: () => void;
};

/** A move of the whole image (a swipe or a drag to close), drawn while the finger is down; `smooth` going back. */
export type Offset = { x: number; y: number; smooth: boolean };
const NO_OFFSET: Offset = { x: 0, y: 0, smooth: false };

/**
 * The zoom and the gestures of the image viewer: the wheel (a trackpad pinch comes as a wheel with Ctrl) zooms around the
 * pointer, a double click or double tap zooms to 2× there and back, two fingers pinch, one drags the image about once
 * zoomed. Unzoomed, a drag sideways swipes to the image before or after and one down (or up) closes, as does a tap beside
 * the image. The image is kept within the screen (see clampView). `smooth` says whether a change of the view should be
 * animated (buttons, double clicks, snapping back), not one that follows the fingers.
 */
export function useZoomPan(stageRef: RefObject<HTMLElement | null>, options: Options) {
  const { fitted, stage, max } = options;
  const [zoom, setZoom] = useState<{ view: View; smooth: boolean }>({ view: IDENTITY, smooth: false });
  const [offset, setOffset] = useState<Offset>(NO_OFFSET);

  // What event handlers read: the latest geometry and view, not those of the render they were made in.
  const latest = useRef({ options, view: IDENTITY });
  useLayoutEffect(() => {
    latest.current.options = options;
  });
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ time: number; point: Point } | null>(null);
  const lastPointerType = useRef("mouse");

  const apply = useCallback((view: View, smooth: boolean) => {
    const { fitted: size, stage: screen, max: most } = latest.current.options;
    const next = clampView(view, size, screen, most);
    latest.current.view = next;
    setZoom({ view: next, smooth });
  }, []);

  /** A point of the screen, from its centre. */
  const fromCentre = useCallback((point: Point): Point => {
    const { stage: screen } = latest.current.options;
    return { x: point.x - screen.width / 2, y: point.y - screen.height / 2 };
  }, []);

  /** Zooms to `scale` (within bounds) keeping the point `at` of the screen (its centre by default) where it is. */
  const zoomTo = useCallback(
    (scale: number, smooth: boolean, at?: Point) => {
      const { max: most } = latest.current.options;
      const bounded = Math.min(most, Math.max(1, scale));
      apply(zoomAround(latest.current.view, bounded, at ? fromCentre(at) : { x: 0, y: 0 }), smooth);
    },
    [apply, fromCentre],
  );
  const zoomBy = useCallback((factor: number) => zoomTo(latest.current.view.scale * factor, true), [zoomTo]);
  const toggleAt = useCallback(
    (at: Point) => (latest.current.view.scale > 1.01 ? apply(IDENTITY, true) : zoomTo(DOUBLE_TAP_SCALE, true, at)),
    [apply, zoomTo],
  );
  /** Back to the image whole, at once (another image is shown). */
  const reset = useCallback(() => {
    gesture.current = null;
    apply(IDENTITY, false);
    setOffset(NO_OFFSET);
  }, [apply]);

  // The wheel zooms instead of scrolling the page under the viewer: a listener that may prevent it (React's is passive).
  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      // A trackpad pinch (Ctrl) sends small steps; a mouse wheel larger ones.
      const factor = Math.exp(-event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.002));
      zoomTo(latest.current.view.scale * factor, false, { x: event.clientX, y: event.clientY });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [stageRef, zoomTo]);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    lastPointerType.current = event.pointerType;
    try {
      // The drag goes on when the pointer leaves the image (or the window).
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser does not know as active (a synthetic event): followed without capture.
    }
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    const view = latest.current.view;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        kind: "pinch",
        start: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        view,
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        onImage: true,
        pointerType: event.pointerType,
      };
      setOffset(NO_OFFSET);
      return;
    }
    if (pointers.current.size > 2) return;
    const onImage = options.image.current?.contains(event.target as Node) ?? false;
    gesture.current = { kind: "press", start: point, view, distance: 0, onImage, pointerType: event.pointerType };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    const current = gesture.current;
    if (!current) return;

    if (current.kind === "pinch") {
      if (pointers.current.size < 2) return;
      const [a, b] = [...pointers.current.values()];
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const scale = Math.min(max, Math.max(1, (current.view.scale * Math.hypot(a.x - b.x, a.y - b.y)) / current.distance));
      const zoomed = zoomAround(current.view, scale, fromCentre(current.start));
      apply({ scale, x: zoomed.x + middle.x - current.start.x, y: zoomed.y + middle.y - current.start.y }, false);
      return;
    }

    const dx = point.x - current.start.x;
    const dy = point.y - current.start.y;
    if (current.kind === "press") {
      if (Math.hypot(dx, dy) < DRAG_PX) return;
      current.kind = current.view.scale > 1.01 ? "pan" : Math.abs(dx) > Math.abs(dy) ? "swipe" : "dismiss";
    }
    if (current.kind === "pan") {
      apply({ ...current.view, x: current.view.x + dx, y: current.view.y + dy }, false);
    } else if (current.kind === "swipe") {
      // Held back where there is no image to go to.
      const blocked = (dx < 0 && !options.hasNext) || (dx > 0 && !options.hasPrevious);
      setOffset({ x: blocked ? dx * 0.25 : dx, y: 0, smooth: false });
    } else if (current.kind === "dismiss") {
      setOffset({ x: 0, y: dy, smooth: false });
    }
  };

  const onPointerEnd = (event: ReactPointerEvent<HTMLElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    const current = gesture.current;
    if (!current) return;
    const cancelled = event.type === "pointercancel";

    if (current.kind === "pinch") {
      // One finger left down goes on dragging the image from where it is.
      const rest = [...pointers.current.values()][0];
      gesture.current = rest
        ? { kind: "pan", start: rest, view: latest.current.view, distance: 0, onImage: true, pointerType: current.pointerType }
        : null;
      return;
    }
    if (pointers.current.size > 0) return;
    gesture.current = null;

    const dx = event.clientX - current.start.x;
    const dy = event.clientY - current.start.y;
    if (current.kind === "swipe") {
      const far = Math.min(SWIPE_PX, stage.width * 0.15);
      const step = cancelled ? 0 : dx <= -far && options.hasNext ? 1 : dx >= far && options.hasPrevious ? -1 : 0;
      if (step !== 0) options.onSwipe(step);
      else setOffset({ x: 0, y: 0, smooth: true });
      return;
    }
    if (current.kind === "dismiss") {
      // Closing from where it was let go (the viewer shrinks or fades it from there).
      if (!cancelled && Math.abs(dy) >= DISMISS_PX) options.onDismiss();
      else setOffset({ x: 0, y: 0, smooth: true });
      return;
    }
    if (current.kind !== "press" || cancelled) return;

    // A tap.
    const point = { x: event.clientX, y: event.clientY };
    if (current.pointerType !== "mouse") {
      const previous = lastTap.current;
      const now = event.timeStamp;
      if (previous && now - previous.time < DOUBLE_TAP_MS && Math.hypot(point.x - previous.point.x, point.y - previous.point.y) < DOUBLE_TAP_PX) {
        lastTap.current = null;
        toggleAt(point);
        return;
      }
      lastTap.current = { time: now, point };
    }
    if (!current.onImage) options.onDismiss();
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    // A double tap is told apart above; some browsers send a double click for it too.
    if (lastPointerType.current === "touch") return;
    toggleAt({ x: event.clientX, y: event.clientY });
  };

  return {
    /** The view as drawn: within bounds for the present geometry. */
    view: clampView(zoom.view, fitted, stage, max),
    smooth: zoom.smooth,
    offset,
    zoomBy,
    reset,
    stageProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onDoubleClick,
    },
  };
}
