import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderHook } from "vitest-browser-react";
import { makeStore } from "@/core/store";
import { portalApi, type ConversationDto, type ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { ACTIVE_WINDOW_MS, applyPresenceSignal, isActiveNow, usePresenceClock } from "./presence";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

type Seen = { lastActiveAt?: string | null; onlineUntil?: string | null; lastSeenApprox?: ConversationMemberDto["lastSeenApprox"] };
const member = (userId: number, seen: Seen = {}): ConversationMemberDto => ({
  userId, fullName: `User ${userId}`, avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member",
  lastActiveAt: null, onlineUntil: null, lastSeenApprox: null, ...seen,
});
/** Someone who went idle an hour ago. */
const idle = (userId: number) => member(userId, { lastActiveAt: iso(NOW - 3_600_000), onlineUntil: iso(NOW - 3_600_000) });

const conversation = (id: number, members: ConversationMemberDto[]) => ({ id, isGroup: false, members }) as unknown as ConversationDto;

/** A store with one list read and one conversation read, as the page has them. */
async function openStore(members: ConversationMemberDto[]) {
  const store = makeStore();
  await store.dispatch(portalApi.util.upsertQueryData("getConversations", {}, { items: [conversation(1, members)], nextCursor: null }));
  await store.dispatch(portalApi.util.upsertQueryData("getConversation", { id: 1 }, conversation(1, members)));
  const read = (id: number) => {
    const state = store.getState();
    const one = portalApi.endpoints.getConversation.select({ id: 1 })(state as never).data;
    const list = portalApi.endpoints.getConversations.select({})(state as never).data;
    return id === 0 ? list!.items[0].members : one!.members;
  };
  return { store, read };
}

const find = (members: ConversationMemberDto[], userId: number) => members.find((m) => m.userId === userId)!;
const online = (members: ConversationMemberDto[], userId: number, now = NOW) => isActiveNow(find(members, userId).onlineUntil, now);

describe("who is active now", () => {
  test("someone is active while their lease has not run out", () => {
    expect(isActiveNow(iso(NOW + 1_000), NOW)).toBe(true);
    expect(isActiveNow(iso(NOW), NOW)).toBe(false);
    expect(isActiveNow(iso(NOW - 1_000), NOW)).toBe(false);
    expect(isActiveNow(null, NOW)).toBe(false);
  });

  test("a recent last activity alone does not make someone active: only the lease does", () => {
    expect(isActiveNow(member(2, { lastActiveAt: iso(NOW - 5_000) }).onlineUntil, NOW)).toBe(false);
  });
});

describe("a presence signal from the hub", () => {
  test("gives someone a lease of one window, in the list and in the conversation read, without reading anything again", async () => {
    const { store, read } = await openStore([idle(2), idle(3)]);

    applyPresenceSignal(store.dispatch, store.getState(), { kind: "PresenceOnline", userId: 2 }, NOW);

    for (const members of [read(0), read(1)]) {
      expect(find(members, 2)).toMatchObject({ lastActiveAt: iso(NOW), onlineUntil: iso(NOW + ACTIVE_WINDOW_MS) });
      expect(online(members, 2)).toBe(true);
      expect(online(members, 2, NOW + ACTIVE_WINDOW_MS)).toBe(false); // the lease runs out by itself
      expect(online(members, 3)).toBe(false); // someone else is not touched
    }
  });

  test("ends someone's lease at once, and their last activity is that moment", async () => {
    const { store, read } = await openStore([member(2, { lastActiveAt: iso(NOW - 10_000), onlineUntil: iso(NOW + 110_000) })]);
    expect(online(read(0), 2)).toBe(true);

    applyPresenceSignal(store.dispatch, store.getState(), { kind: "PresenceOffline", userId: 2 }, NOW);

    for (const members of [read(0), read(1)]) {
      expect(find(members, 2)).toMatchObject({ lastActiveAt: iso(NOW), onlineUntil: iso(NOW) });
      expect(online(members, 2)).toBe(false);
    }
  });

  test("takes someone seen typing as active for a minute, and never shortens a longer lease", async () => {
    const { store, read } = await openStore([idle(2), member(3, { lastActiveAt: iso(NOW - 5_000), onlineUntil: iso(NOW + 100_000) })]);

    applyPresenceSignal(store.dispatch, store.getState(), { kind: "Typing", userId: 2 }, NOW);
    applyPresenceSignal(store.dispatch, store.getState(), { kind: "Typing", userId: 3 }, NOW);

    const members = read(0);
    expect(online(members, 2, NOW + 30_000)).toBe(true);
    expect(online(members, 2, NOW + 61_000)).toBe(false);
    expect(find(members, 3).onlineUntil).toBe(iso(NOW + 100_000));
  });

  test("leaves someone whose last activity is hidden as they are: no dot shows what privacy hides", async () => {
    const { store, read } = await openStore([member(2, { lastSeenApprox: "Recently" })]);

    for (const kind of ["PresenceOnline", "Typing", "PresenceOffline"]) {
      applyPresenceSignal(store.dispatch, store.getState(), { kind, userId: 2 }, NOW);
    }

    for (const members of [read(0), read(1)]) {
      expect(find(members, 2)).toMatchObject({ lastActiveAt: null, onlineUntil: null, lastSeenApprox: "Recently" });
    }
  });

  test("ignores a signal that names nobody, and kinds that are not about presence", async () => {
    const { store, read } = await openStore([member(2)]);

    applyPresenceSignal(store.dispatch, store.getState(), { kind: "PresenceOnline", userId: null }, NOW);
    applyPresenceSignal(store.dispatch, store.getState(), { kind: "Messages", userId: 2 }, NOW);

    expect(find(read(0), 2)).toMatchObject({ lastActiveAt: null, onlineUntil: null });
  });
});

describe("the shared clock", () => {
  afterEach(() => vi.useRealTimers());

  test("moves on every 30 seconds while shown, so a lease runs out without anything being sent", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    const lease = iso(NOW + 45_000);
    const { result } = await renderHook(() => isActiveNow(lease, usePresenceClock()));
    expect(result.current).toBe(true);

    await act(async () => void vi.advanceTimersByTime(30_000));
    expect(result.current).toBe(true);
    await act(async () => void vi.advanceTimersByTime(30_000));
    expect(result.current).toBe(false);
  });
});
