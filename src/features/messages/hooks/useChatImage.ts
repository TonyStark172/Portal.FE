"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { fetchProtected } from "@/shared/api/fetchProtected";
import { useLogin } from "@/shared/session/login";
import type { SessionState } from "@/shared/session/sessionSlice";
import { IMAGE_NEAR, IMAGE_VISIBLE, peekImage, requestImage, type ImagePriority, type ImageRequest } from "../lib/imageCache";

/** How near the screen an element is: 0 far from it, 1 within the margin around it, 2 on it. */
export type VisibilityLevel = 0 | 1 | 2;

type Listener = (intersecting: boolean) => void;
type SharedObserver = { observer: IntersectionObserver; listeners: Map<Element, Set<Listener>> };

// One observer per margin, shared by every element watched with it (a long thread has hundreds of them).
const observers = new Map<string, SharedObserver>();

/** Calls `listener` whenever `node` comes within `margin` of the screen or leaves it; returns the means to stop. */
function watch(node: Element, margin: string, listener: Listener): () => void {
  let shared = observers.get(margin);
  if (!shared) {
    const listeners = new Map<Element, Set<Listener>>();
    // The margin also widens what scroll containers (the thread's own scroller) clip, where the browser supports it.
    const options: IntersectionObserverInit & { scrollMargin?: string } = { rootMargin: margin, scrollMargin: margin };
    const observer = new IntersectionObserver((observed) => {
      // In order: the last one about an element is its present state.
      for (const entry of observed) for (const call of listeners.get(entry.target) ?? []) call(entry.isIntersecting);
    }, options);
    shared = { observer, listeners };
    observers.set(margin, shared);
  }
  const { observer, listeners } = shared;
  let mine = listeners.get(node);
  if (!mine) {
    mine = new Set();
    listeners.set(node, mine);
    observer.observe(node);
  } else {
    // Its state is only told on changes: ask for it afresh for the new listener.
    observer.unobserve(node);
    observer.observe(node);
  }
  mine.add(listener);
  return () => {
    mine.delete(listener);
    if (mine.size > 0 || listeners.get(node) !== mine) return;
    listeners.delete(node);
    observer.unobserve(node);
  };
}

/**
 * Whether an element has come near the screen yet (and then stays "seen"): what is far down a long list or grid is not
 * loaded until it is about to be looked at. Returns a ref for the element, the answer, and how near the screen it is
 * now (`VisibilityLevel`, which `useChatImage` takes to download what is on the screen first and to stop downloading
 * what went far away).
 */
export function useSeen<T extends Element>(rootMargin = "400px"): [(node: T | null) => void, boolean, VisibilityLevel] {
  const [node, setNode] = useState<T | null>(null);
  const [near, setNear] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    if (!node) return;
    const stopNear = watch(node, rootMargin, (hit) => {
      setNear(hit);
      if (hit) setSeen(true);
    });
    const stopOnScreen = watch(node, "0px", (hit) => {
      setOnScreen(hit);
      if (hit) setSeen(true);
    });
    return () => {
      stopNear();
      stopOnScreen();
    };
  }, [node, rootMargin]);

  const level: VisibilityLevel = !node ? 0 : onScreen ? 2 : near ? 1 : 0;
  return [useCallback((element: T | null) => setNode(element), []), seen, level];
}

/**
 * An image of a conversation (it needs the access token, so a plain <img src> cannot load it) as an object URL, shared
 * through the page's image cache; undefined until it is there.
 *
 * `enabled` says whether (and how urgently) it is wanted: false downloads nothing; true downloads it at once (behind the
 * others already waiting); a `VisibilityLevel` downloads it while it is near or on the screen, those on it first, and
 * stops (or never starts) its download when it goes far away before it is there; once it is there, it is kept while
 * the component is mounted. `urgency`, when given, is the priority of its download whatever `enabled` says (e.g.
 * `IMAGE_OPENED` for an image the reader opened).
 */
export function useChatImage(
  path: string | null | undefined,
  enabled: boolean | VisibilityLevel = true,
  urgency?: ImagePriority,
): string | undefined {
  const store = useStore<{ session: SessionState }>();
  const login = useLogin();
  const [loaded, setLoaded] = useState<{ path: string; url: string }>();

  const have = loaded?.path === path;
  const priority = urgency ?? (enabled === true || enabled === 2 ? IMAGE_VISIBLE : IMAGE_NEAR);
  // An image there already is kept while it is shown somewhere near (a level), not when switched off (a boolean).
  const wanted = typeof enabled === "number" ? enabled > 0 || have : enabled;

  const request = useRef<ImageRequest | null>(null);
  const latestPriority = useRef(priority);
  useEffect(() => {
    latestPriority.current = priority;
    request.current?.setPriority(priority);
  }, [priority]);

  useEffect(() => {
    if (!path || !wanted || login === null) return;
    let active = true;
    const current = requestImage(
      login,
      path,
      (signal) =>
        fetchProtected(store, path, signal).then((response) =>
          response.ok ? response.blob() : Promise.reject(new Error(String(response.status))),
        ),
      latestPriority.current,
    );
    request.current = current;
    current.promise.then(
      (url) => {
        if (active) setLoaded({ path, url });
      },
      () => {
        // No image (or stopped): the placeholder stays.
      },
    );
    return () => {
      active = false;
      request.current = null;
      current.release();
    };
  }, [path, wanted, login, store]);

  if (!path || login === null) return undefined;
  // Downloaded before (by another bubble, the grid…): there at the first render, without a flash of placeholder.
  return loaded?.path === path ? loaded.url : wanted ? peekImage(login, path) : undefined;
}
