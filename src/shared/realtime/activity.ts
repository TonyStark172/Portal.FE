/**
 * Whether the person is "there", as Telegram's web client decides it (its IdleController): the page counts as idle while
 * its window is out of focus or hidden, and is idle again after a reload until the user first does something (so a
 * page reloaded, or left open unseen, is never "online"). It is active again at once when the window gets the focus
 * back, or on the first mouse move, key press or touch.
 *
 * `onChange` is called with every change, `true` when the user became active and `false` when they went idle.
 */
export type ActivityTracker = {
  /** Whether the user is active right now. */
  isActive: () => boolean;
  /** Stops listening. */
  stop: () => void;
};

/** What shows the user is at the page (the first of them wakes an idle page, after a reload). */
const INTERACTION_EVENTS = ["mousemove", "pointerdown", "keydown", "touchstart", "wheel"] as const;

/** Can the user be seen to be here: the page is in front, and its window has the focus. */
function canBeActive(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function trackActivity(onChange: (active: boolean) => void): ActivityTracker {
  let active = false;
  const set = (value: boolean) => {
    if (active === value) return;
    active = value;
    onChange(value);
  };

  const wake = () => {
    if (!active && canBeActive()) set(true);
  };
  const onFocus = () => set(canBeActive());
  const onBlur = () => set(false);
  const onVisibility = () => set(canBeActive());
  const onHide = () => set(false);

  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  // A page going away says so, as best it can: the server also stops counting it after a couple of minutes.
  window.addEventListener("pagehide", onHide);
  document.addEventListener("visibilitychange", onVisibility);
  for (const event of INTERACTION_EVENTS) window.addEventListener(event, wake, { passive: true });

  return {
    isActive: () => active,
    stop: () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      for (const event of INTERACTION_EVENTS) window.removeEventListener(event, wake);
    },
  };
}
