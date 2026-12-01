import { describe, expect, test } from "vitest";
import type { ChatMessageDto } from "@/shared/api/generated/portalApi";
import { addToSelection, asRecalled, dragSelection, forwardBlock, MAX_SELECTED, NO_SELECTION, pruneSelection, rangeOf, selectedTexts } from "./selection";

const message = (id: number, over: Partial<ChatMessageDto> = {}): ChatMessageDto => ({
  id,
  conversationId: 7,
  kind: "Text",
  senderId: 2,
  content: `Tin ${id}`,
  sentAt: "2026-11-24T08:00:00Z",
  editedAt: null,
  isRecalled: false,
  recalledById: null,
  isForwarded: false,
  expiresAt: null,
  replyRemoved: false,
  pinnedAt: null,
  pinnedById: null,
  replyTo: null,
  attachments: [],
  reactions: [],
  systemEvent: null,
  eventNames: [],
  mentions: [],
  clientMessageId: null,
  poll: null,
  ...over,
});
/** Newest first, as the thread lists them. */
const thread = (count: number) => Array.from({ length: count }, (_, i) => message(count - i));

describe("selecting messages", () => {
  test("stops at 100, and says some were left out", () => {
    const { next, capped } = addToSelection(NO_SELECTION, thread(120));
    expect(next.size).toBe(MAX_SELECTED);
    expect(capped).toBe(true);
    expect(addToSelection(next, [message(500)]).capped).toBe(true);
    expect(addToSelection(NO_SELECTION, thread(100)).capped).toBe(false);
  });

  test("leaves out lines about the group and messages still on their way", () => {
    const { next } = addToSelection(NO_SELECTION, [message(3, { kind: "System" }), message(-1, { clientMessageId: "c" }), message(2)]);
    expect([...next.keys()]).toEqual([2]);
  });

  test("drops what is no longer loaded or was recalled since it was picked, and keeps the same object otherwise", () => {
    const messages = thread(5);
    const selection = new Map([[5, false], [4, false], [3, true]]);
    expect(pruneSelection(selection, messages)).toBe(selection);
    const after = [message(5, { isRecalled: true }), message(3, { isRecalled: true }), ...thread(2)];
    expect([...pruneSelection(selection, after).keys()]).toEqual([3]);
  });

  test("a range goes from one to the other in the thread's order, skipping lines about the group", () => {
    const messages = [message(5), message(4, { kind: "System" }), message(3), message(2), message(1)];
    expect(rangeOf(messages, 2, 5).map((m) => m.id)).toEqual([5, 3, 2]);
    expect(rangeOf(messages, 5, 2).map((m) => m.id)).toEqual([5, 3, 2]);
    expect(rangeOf(messages, 9, 2)).toEqual([]);
  });

  test("a drag selects every message from where it began to where it is, skipping lines about the group", () => {
    const messages = [message(5), message(4, { kind: "System" }), message(3), message(2), message(1)];
    const { next, capped } = dragSelection(new Map([[1, false]]), messages, 2, 5, true);
    expect([...next.keys()].sort()).toEqual([1, 2, 3, 5]);
    expect(capped).toBe(false);
    // Nothing new: the same object.
    expect(dragSelection(next, messages, 5, 3, true).next).toBe(next);
  });

  test("a drag that began on a selected message deselects what it passes over", () => {
    const messages = thread(5);
    const selection = new Map([[5, false], [4, false], [3, false], [1, false]]);
    expect([...dragSelection(selection, messages, 4, 2, false).next.keys()]).toEqual([5, 1]);
    const none = new Map([[5, false]]);
    expect(dragSelection(none, messages, 3, 1, false).next).toBe(none);
  });

  test("a drag stops at 100, keeping those nearest to where it began", () => {
    const messages = thread(150);
    // From the oldest up towards the newest.
    const up = dragSelection(NO_SELECTION, messages, 1, 150, true);
    expect(up.capped).toBe(true);
    expect(up.next.size).toBe(MAX_SELECTED);
    expect(up.next.has(1) && up.next.has(100) && !up.next.has(101)).toBe(true);
    // From the newest down.
    const down = dragSelection(NO_SELECTION, messages, 150, 1, true);
    expect(down.next.has(150) && down.next.has(51) && !down.next.has(50)).toBe(true);
  });

  test("cannot be forwarded with a poll or a recalled message among them", () => {
    expect(forwardBlock([message(1), message(2)])).toBeNull();
    expect(forwardBlock([message(1), message(2, { kind: "Poll" })])).toBe("messages.select.forwardBlockedPoll");
    expect(forwardBlock([message(1, { isRecalled: true })])).toBe("messages.select.forwardBlockedRecalled");
  });

  test("copies the texts the oldest first, without the recalled ones", () => {
    expect(selectedTexts([message(3), message(2, { isRecalled: true, content: "" }), message(1), message(4, { content: "" })])).toBe("Tin 1\n\nTin 3");
  });

  test("a message recalled keeps nothing of what it said", () => {
    const recalled = asRecalled(message(1, { pinnedAt: "2026-11-24T09:00:00Z", reactions: [{ emoji: "👍", userIds: [1] }] }), 1);
    expect(recalled).toMatchObject({ isRecalled: true, recalledById: 1, content: "", reactions: [], pinnedAt: null, attachments: [] });
  });
});
