"use client";

import { useSyncExternalStore } from "react";
import type { AppDispatch, RootState } from "@/core/store";
import { portalApi, type ConversationMemberDto } from "@/shared/api/generated/portalApi";

/**
 * How long someone counts as active after the hub says they came online: their lease ("online until", Telegram's
 * `expires`). The server renews it with each heartbeat (about every 50 seconds while they use a page) and uses the
 * same window (`ConversationActivity.ActiveWindow`); the page reads the renewed lease when it reads the conversation
 * again. Nothing has to say that someone went away: their lease just runs out.
 */
export const ACTIVE_WINDOW_MS = 2 * 60_000;

/** Someone seen typing is taken as active this long (Telegram's `forceUserOnline`, 60 seconds). */
const SEEN_DOING_SOMETHING_MS = 60_000;

/** When people's clocks are read again, to bring a dot or a label to its end without anything having been sent. */
const CLOCK_TICK_MS = 30_000;

/** Whether someone is active now: their lease (`onlineUntil`) has not run out. Null when they are not, or hide it. */
export function isActiveNow(onlineUntil: string | null | undefined, now = Date.now()): boolean {
  return !!onlineUntil && new Date(onlineUntil).getTime() > now;
}

type Presence = Pick<ConversationMemberDto, "lastActiveAt" | "onlineUntil" | "lastSeenApprox">;

/**
 * What a presence signal makes of someone: online for a window from now, idle from now (their lease ends, their last
 * activity is now), or, seen typing, online for a minute unless their lease runs longer. Null for any other signal.
 */
function presenceAfter(kind: string, member: Presence, now: number): Pick<Presence, "lastActiveAt" | "onlineUntil"> | null {
  const at = new Date(now).toISOString();
  if (kind === "PresenceOnline") return { lastActiveAt: at, onlineUntil: new Date(now + ACTIVE_WINDOW_MS).toISOString() };
  if (kind === "PresenceOffline") return { lastActiveAt: at, onlineUntil: at };
  if (kind === "Typing") {
    const until = now + SEEN_DOING_SOMETHING_MS;
    const lease = member.onlineUntil ? new Date(member.onlineUntil).getTime() : 0;
    return { lastActiveAt: at, onlineUntil: new Date(Math.max(lease, until)).toISOString() };
  }
  return null;
}

/** The signals that say something about someone's presence. */
const PRESENCE_SIGNALS = new Set(["PresenceOnline", "PresenceOffline", "Typing"]);

/**
 * Applies what the hub says about someone's presence to the conversations already read, in place, as Telegram's client
 * applies `updateUserStatus` — without reading the lists again: a status change is common, the lists are large. A person
 * seen typing counts as active for a minute (`forceUserOnline`). Someone whose last activity the reader may not see
 * (they hide it, or the reader hides theirs: only an approximate `lastSeenApprox` is known) is left as they are, so a
 * signal never shows what the privacy setting hides.
 */
export function applyPresenceSignal(
  dispatch: AppDispatch,
  state: RootState,
  signal: { kind: string; userId?: number | null },
  now = Date.now(),
): void {
  const userId = signal.userId;
  if (userId == null || !PRESENCE_SIGNALS.has(signal.kind)) return;

  const update = (members: ConversationMemberDto[]) => {
    for (const member of members) {
      if (member.userId !== userId || member.lastSeenApprox) continue;
      const next = presenceAfter(signal.kind, member, now);
      if (!next) continue;
      member.lastActiveAt = next.lastActiveAt;
      member.onlineUntil = next.onlineUntil;
    }
  };

  for (const arg of portalApi.util.selectCachedArgsForQuery(state, "getConversations")) {
    dispatch(portalApi.util.updateQueryData("getConversations", arg, (page) => void page.items.forEach((conversation) => update(conversation.members))));
  }
  for (const arg of portalApi.util.selectCachedArgsForQuery(state, "getConversation")) {
    dispatch(portalApi.util.updateQueryData("getConversation", arg, (conversation) => void update(conversation.members)));
  }
  renewClock();
}

// One shared clock for every dot and label that must run out on its own.
let clock = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const subscribers = new Set<() => void>();

/** Reads the time again at once (a presence signal has just changed who is active, and must not be judged by a clock up to 30 seconds old). */
function renewClock(): void {
  clock = Date.now();
  subscribers.forEach((subscriber) => subscriber());
}

function subscribeToClock(callback: () => void): () => void {
  subscribers.add(callback);
  if (timer === undefined) {
    clock = Date.now();
    timer = setInterval(renewClock, CLOCK_TICK_MS);
  }
  return () => {
    subscribers.delete(callback);
    if (subscribers.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** "Now", renewed every 30 seconds while something shows it: lets an "active now" dot end by itself once its lease runs out (Telegram checks every minute). */
export function usePresenceClock(): number {
  return useSyncExternalStore(subscribeToClock, () => clock, () => clock);
}
