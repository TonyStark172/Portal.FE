import { describe, expect, test } from "vitest";
import type { ConversationDto } from "@/shared/api/generated/portalApi";
import { countsAsUnread, withMentionsSeen } from "./unreadMentions";

const conversation = (changes: Partial<ConversationDto> = {}) =>
  ({ unreadCount: 0, isMuted: false, unreadMentionCount: 0, unreadMentionMessageIds: [], ...changes }) as ConversationDto;

describe("withMentionsSeen", () => {
  test("takes the messages seen out of the unseen mentions and the count down by as many", () => {
    const seen = withMentionsSeen(conversation({ unreadMentionCount: 3, unreadMentionMessageIds: [4, 7, 9] }), [7, 9, 12]);
    expect(seen.unreadMentionMessageIds).toEqual([4]);
    expect(seen.unreadMentionCount).toBe(1);
  });

  test("leaves the conversation as it is when none of them was unseen", () => {
    const before = conversation({ unreadMentionCount: 1, unreadMentionMessageIds: [4] });
    expect(withMentionsSeen(before, [5])).toBe(before);
  });

  test("never counts below none", () => {
    expect(withMentionsSeen(conversation({ unreadMentionCount: 0, unreadMentionMessageIds: [4] }), [4]).unreadMentionCount).toBe(0);
  });
});

describe("countsAsUnread (the menu's count of conversations)", () => {
  test("counts one with unread messages, not one without", () => {
    expect(countsAsUnread(conversation({ unreadCount: 2 }))).toBe(true);
    expect(countsAsUnread(conversation())).toBe(false);
  });

  test("leaves a muted one out unless some of its unread messages mention the reader", () => {
    expect(countsAsUnread(conversation({ unreadCount: 2, isMuted: true }))).toBe(false);
    expect(countsAsUnread(conversation({ unreadCount: 2, isMuted: true, unreadMentionCount: 1 }))).toBe(true);
    // Mentions not seen yet, but everything read: nothing unread to count.
    expect(countsAsUnread(conversation({ isMuted: true, unreadMentionCount: 1 }))).toBe(false);
  });
});
