"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { invokeHub, onHubSignal, type HubSignal } from "@/shared/realtime/hub";

/** A typing signal shows for this long unless repeated (the sender repeats it every few seconds while typing). */
const TYPING_SHOWN_MS = 5_000;
/** The sender tells the hub at most this often while typing. */
const TYPING_REPEAT_MS = 3_000;

type Typers = ReadonlyMap<number, number>;
const NOBODY: Typers = new Map();

/**
 * Who is typing, by conversation: user id → when they stop showing. One store for the whole page, so the open thread
 * and the conversation list agree, fed by one hub subscription while anything shows it. Each conversation's map is
 * replaced, never changed, so a component re-renders only when its own conversation changes.
 */
const typing = new Map<number, Typers>();
const subscribers = new Set<() => void>();
let stopListening: (() => void) | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

function setTypers(conversationId: number, typers: Typers): void {
  if (typers.size > 0) typing.set(conversationId, typers);
  else typing.delete(conversationId);
  scheduleExpiry();
  subscribers.forEach((notify) => notify());
}

function stopShowing(conversationId: number, userId: number): void {
  const current = typing.get(conversationId);
  if (!current?.has(userId)) return;
  const typers = new Map(current);
  typers.delete(userId);
  setTypers(conversationId, typers);
}

/** Wakes up when the first one's time is up; a timer that fires early just finds nothing due and waits again. */
function scheduleExpiry(): void {
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
  const times = [...typing.values()].flatMap((typers) => [...typers.values()]);
  if (times.length === 0) return;
  expiryTimer = setTimeout(dropExpired, Math.max(0, Math.min(...times) - Date.now()));
}

function dropExpired(): void {
  const now = Date.now();
  let changed = false;
  for (const [conversationId, typers] of typing) {
    const left = new Map([...typers].filter(([, until]) => until > now));
    if (left.size === typers.size) continue;
    changed = true;
    if (left.size > 0) typing.set(conversationId, left);
    else typing.delete(conversationId);
  }
  scheduleExpiry();
  if (changed) subscribers.forEach((notify) => notify());
}

function hear(signal: HubSignal): void {
  const { conversationId, userId } = signal;
  if (!conversationId || !userId) return;
  if (signal.kind === "Typing") setTypers(conversationId, new Map(typing.get(conversationId)).set(userId, Date.now() + TYPING_SHOWN_MS));
  else if (signal.kind === "TypingStopped") stopShowing(conversationId, userId);
}

function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  stopListening ??= onHubSignal(hear);
  return () => {
    subscribers.delete(notify);
    if (subscribers.size > 0) return;
    // Nobody shows it, and signals are no longer heard: what is kept would only go stale.
    stopListening?.();
    stopListening = null;
    typing.clear();
    scheduleExpiry();
  };
}

/** Who is typing in the conversation right now, as user ids; someone whose message arrives stops showing. */
export function useTypingUsers(conversationId: number, lastSenderKey: string): number[] {
  const typers = useSyncExternalStore(
    subscribe,
    () => typing.get(conversationId) ?? NOBODY,
    () => NOBODY,
  );

  // A message from someone means they have finished typing it (not the latest one already there when first shown).
  // Before paint, so the thread never shows the message and its typing bubble together.
  const seenKey = useRef(lastSenderKey);
  useLayoutEffect(() => {
    if (seenKey.current === lastSenderKey) return;
    seenKey.current = lastSenderKey;
    stopShowing(conversationId, Number(lastSenderKey.split(":")[1]));
  }, [conversationId, lastSenderKey]);

  return useMemo(() => [...typers.keys()], [typers]);
}

/**
 * Returns a function to call with the composer's text on each change: while there is text it tells the others at most
 * every few seconds; once the text is emptied, or the conversation left, it tells them the user stopped.
 */
export function useTypingNotifier(conversationId: number): (text: string) => void {
  /** When the hub was last told the user is typing; 0 when it has not been since they stopped. */
  const last = useRef(0);
  useEffect(() => {
    const told = last;
    told.current = 0;
    return () => {
      if (told.current) invokeHub("StopTyping", conversationId);
      told.current = 0;
    };
  }, [conversationId]);

  return useCallback(
    (text: string) => {
      if (!text) {
        // Typing again is then told at once.
        if (last.current) invokeHub("StopTyping", conversationId);
        last.current = 0;
        return;
      }
      const now = Date.now();
      if (now - last.current < TYPING_REPEAT_MS) return;
      last.current = now;
      invokeHub("Typing", conversationId);
    },
    [conversationId],
  );
}
