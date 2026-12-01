/** The geometry of the image viewer: fitting an image to the screen, zooming and panning it, and growing it from a thumbnail. */

export type Size = { width: number; height: number };
export type Box = { left: number; top: number; width: number; height: number };
/** How the image is zoomed: its scale, and how far its centre is moved from the centre of the screen (px). */
export type View = { scale: number; x: number; y: number };

export const IDENTITY: View = { scale: 1, x: 0, y: 0 };
/** The scale a double click or double tap zooms to. */
export const DOUBLE_TAP_SCALE = 2;
/** How much one press of + or − zooms. */
export const ZOOM_STEP = 1.5;
/** The least zoom allowed: four times, or more for a large image, so its own pixels can always be seen. */
const MIN_MAX_SCALE = 4;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The size an image of `natural` size is drawn at in `box`: as large as fits, never larger than it is. */
export function fitSize(natural: Size, box: Size): Size {
  const scale = Math.min(1, box.width / natural.width, box.height / natural.height);
  return { width: Math.max(1, natural.width * scale), height: Math.max(1, natural.height * scale) };
}

/** How far an image drawn at `fitted` size may be zoomed. */
export function maxScale(natural: Size, fitted: Size): number {
  return Math.max(MIN_MAX_SCALE, natural.width / fitted.width);
}

/**
 * Keeps a view within bounds: its scale between 1 and `max`, and, zoomed, the image never pulled further than its edges
 * (it covers the screen where it is larger than it, and stays in its middle where it is not).
 */
export function clampView(view: View, fitted: Size, stage: Size, max: number): View {
  const scale = clamp(view.scale, 1, max);
  const reachX = Math.max(0, (fitted.width * scale - stage.width) / 2);
  const reachY = Math.max(0, (fitted.height * scale - stage.height) / 2);
  // `|| 0`: no -0 from a centred image.
  return { scale, x: clamp(view.x, -reachX, reachX) || 0, y: clamp(view.y, -reachY, reachY) || 0 };
}

/** The view zoomed to `scale` keeping the point `at` (from the centre of the screen) where it is. */
export function zoomAround(view: View, scale: number, at: { x: number; y: number }): View {
  const ratio = scale / view.scale;
  return { scale, x: at.x - ratio * (at.x - view.x), y: at.y - ratio * (at.y - view.y) };
}

/** What is visible of an element (by the screen and every box around it that clips), as a part of its own area. */
export function visibleShare(element: Element): number {
  const rect = element.getBoundingClientRect();
  const area = rect.width * rect.height;
  if (area <= 0) return 0;
  let left = Math.max(rect.left, 0);
  let top = Math.max(rect.top, 0);
  let right = Math.min(rect.right, window.innerWidth);
  let bottom = Math.min(rect.bottom, window.innerHeight);
  for (let parent = element.parentElement; parent && right > left && bottom > top; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const box = parent.getBoundingClientRect();
    left = Math.max(left, box.left);
    top = Math.max(top, box.top);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
  }
  return right > left && bottom > top ? ((right - left) * (bottom - top)) / area : 0;
}

/**
 * The first frame of the image growing out of a thumbnail (FLIP): the image's box (`to`, where it is laid out) moved and
 * scaled onto the thumbnail's box (`from`) so as to cover it, cut to it, its corners rounded as the thumbnail's
 * (`radius`). The image is drawn whole in its box, and the thumbnail covers its own, so they line up.
 */
export function thumbnailFrame(from: Box, to: Box, radius = 0): { transform: string; clipPath: string } {
  const scale = Math.max(from.width / to.width, from.height / to.height);
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  // The part of the image the thumbnail shows, in the image's own pixels (before it is scaled).
  const insetX = Math.max(0, (to.width - from.width / scale) / 2);
  const insetY = Math.max(0, (to.height - from.height / scale) / 2);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    transform: `translate(${round(dx)}px, ${round(dy)}px) scale(${Number(scale.toFixed(4))})`,
    clipPath: `inset(${round(insetY)}px ${round(insetX)}px round ${round(radius / scale)}px)`,
  };
}

/** Whether the reader asked their system for less motion (read each time, so a change counts at once). */
export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
