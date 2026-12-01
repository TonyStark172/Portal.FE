import { prefersReducedMotion } from "./mediaViewer";

/*
 * A reaction the reader chooses flies from where it was chosen (a cell of the menu's strip, the quick button, the picker)
 * to its chip in the message, as Telegram flies it (reactionFlight.ts):
 *
 * - as it is chosen, a picture of it stays where it was (`holdReactionFlight`), over the menu that goes;
 * - once the message shows the chip (`launchReactionFlight`, from the chips), the picture goes there on a slight
 *   parabola, growing or shrinking to the chip's emoji; a chip new to the message is hidden until it lands, then grows
 *   in; one there already fills in. A small burst goes out around it as it lands.
 *
 * Only with full motion: with less, the chip is simply there.
 */

const DURATION = 300;
/** How high over the straight way the middle of the flight goes (px). */
const ELEVATION = 30;
const STEPS = 16;
/** How long a picture waits for the message to show its chip, then fades. */
const HOLD_TIMEOUT = 1000;
const DROP_MS = 150;
const BURST_MS = 400;
const PARTICLES = 6;

type Held = { element: HTMLElement; size: number; timer: ReturnType<typeof setTimeout> };

const held = new Map<string, Held>();
const keyOf = (messageId: number, emoji: string) => `${messageId}:${emoji}`;

/** The layer flights and bursts are drawn on, over everything and taking no pointer. */
function layer(): HTMLElement {
  let element = document.getElementById("reaction-flights");
  if (!element) {
    element = document.createElement("div");
    element.id = "reaction-flights";
    element.setAttribute("aria-hidden", "true");
    Object.assign(element.style, { position: "fixed", inset: "0", zIndex: "100", pointerEvents: "none", overflow: "hidden" });
    document.body.append(element);
  }
  return element;
}

function drop(flight: Held) {
  const fade = flight.element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DROP_MS, fill: "forwards" });
  fade.onfinish = () => flight.element.remove();
}

/**
 * The reader chose `emoji` for message `messageId` from `source` (the element that shows it): a picture of it stays there
 * until the chip shows. Nothing with reduced motion.
 */
export function holdReactionFlight(messageId: number, emoji: string, source: Element | null | undefined) {
  if (!source || prefersReducedMotion()) return;
  const box = source.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return;
  const key = keyOf(messageId, emoji);
  const before = held.get(key);
  if (before) {
    clearTimeout(before.timer);
    before.element.remove();
  }
  // The emoji's own size where it was chosen: its font size, or the box's height for a picture.
  const fontSize = Number.parseFloat(getComputedStyle(source).fontSize) || box.height;
  const size = Math.min(fontSize * 1.2, box.height || fontSize);
  const element = document.createElement("span");
  element.className = "reaction-flight";
  element.textContent = emoji;
  Object.assign(element.style, {
    position: "fixed",
    left: `${box.left + box.width / 2 - size / 2}px`,
    top: `${box.top + box.height / 2 - size / 2}px`,
    width: `${size}px`,
    height: `${size}px`,
    fontSize: `${size / 1.2}px`,
    lineHeight: `${size}px`,
    textAlign: "center",
  });
  layer().append(element);
  const flight: Held = {
    element,
    size,
    timer: setTimeout(() => {
      held.delete(key);
      drop(flight);
    }, HOLD_TIMEOUT),
  };
  held.set(key, flight);
}

/** Whether a picture of `emoji` waits to fly to message `messageId`. */
export const isReactionFlightHeld = (messageId: number, emoji: string) => held.has(keyOf(messageId, emoji));

/** A small burst around `target`: a ring and a few dots going out (reduced motion: none). */
export function burstAround(target: Element) {
  if (prefersReducedMotion()) return;
  const box = target.getBoundingClientRect();
  const centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const radius = Math.max(box.width, box.height) / 2;
  const burst = document.createElement("span");
  burst.className = "reaction-burst";
  Object.assign(burst.style, { position: "fixed", left: `${centre.x}px`, top: `${centre.y}px` });
  const ring = document.createElement("span");
  ring.className = "reaction-burst-ring";
  Object.assign(ring.style, { width: `${radius * 2}px`, height: `${radius * 2}px`, left: `${-radius}px`, top: `${-radius}px` });
  burst.append(ring);
  ring.animate(
    [{ transform: "scale(0.5)", opacity: 0.9 }, { transform: "scale(1.9)", opacity: 0 }],
    { duration: BURST_MS, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "forwards" },
  );
  for (let i = 0; i < PARTICLES; i++) {
    const angle = (i / PARTICLES) * 2 * Math.PI - Math.PI / 2;
    const dot = document.createElement("span");
    dot.className = "reaction-burst-dot";
    burst.append(dot);
    const distance = radius + 14;
    dot.animate(
      [
        { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
        { transform: `translate(calc(-50% + ${Math.cos(angle) * distance}px), calc(-50% + ${Math.sin(angle) * distance}px)) scale(0.2)`, opacity: 0 },
      ],
      { duration: BURST_MS, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "forwards" },
    );
  }
  layer().append(burst);
  setTimeout(() => burst.remove(), BURST_MS + 50);
}

/**
 * The chip of `emoji` on message `messageId` is shown (`chip`, its emoji `target`): the picture held for it, if any, flies
 * there. A chip new to the message (`isNew`) is hidden until it lands and then grows in; one there before fills in
 * (`fill`). Returns whether a flight took place.
 */
export function launchReactionFlight(
  messageId: number,
  emoji: string,
  { chip, target, fill, isNew }: { chip: HTMLElement; target: HTMLElement; fill: HTMLElement | null; isNew: boolean },
): boolean {
  const key = keyOf(messageId, emoji);
  const flight = held.get(key);
  if (!flight) return false;
  held.delete(key);
  clearTimeout(flight.timer);
  if (isNew) chip.style.visibility = "hidden";
  const show = () => {
    chip.style.visibility = "";
  };
  // Once the list has settled where the message now is (its place is held as it grows).
  requestAnimationFrame(() => {
    const to = target.getBoundingClientRect();
    if (!chip.isConnected || to.width === 0) {
      show();
      drop(flight);
      return;
    }
    const from = flight.element.getBoundingClientRect();
    const size = Math.max(to.height, 1) * 1.1;
    const scaleFrom = from.width / size;
    const left = to.left + to.width / 2 - size / 2;
    const top = to.top + to.height / 2 - size / 2;
    Object.assign(flight.element.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${size}px`,
      height: `${size}px`,
      fontSize: `${size / 1.2}px`,
      lineHeight: `${size}px`,
    });
    const dx = from.left + from.width / 2 - (left + size / 2);
    const dy = from.top + from.height / 2 - (top + size / 2);
    const elevation = Math.hypot(dx, dy) < 5 ? 0 : ELEVATION;
    const frames: Keyframe[] = [];
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      const x = dx * (1 - t);
      const y = dy * (1 - t) - elevation * 4 * t * (1 - t);
      const scale = scaleFrom + (1 - scaleFrom) * t;
      frames.push({ transform: `translate(${x}px, ${y}px) scale(${scale})`, offset: t });
    }
    const animation = flight.element.animate(frames, { duration: DURATION, easing: "cubic-bezier(0.3, 0, 0.4, 1)", fill: "forwards" });
    animation.onfinish = () => {
      flight.element.remove();
      show();
      if (isNew) chip.animate([{ transform: "scale(0)" }, { transform: "scale(1)" }], { duration: 200, easing: "cubic-bezier(0.3, 0.7, 0.4, 1.3)" });
      else fill?.animate([{ transform: "scale(0)" }, { transform: "scale(1)" }], { duration: 200, easing: "ease-out" });
      burstAround(target);
    };
  });
  return true;
}

/** Drops every picture waiting and every flight and burst on their way (for tests). */
export function resetReactionFlights() {
  for (const flight of held.values()) clearTimeout(flight.timer);
  held.clear();
  document.getElementById("reaction-flights")?.remove();
}
