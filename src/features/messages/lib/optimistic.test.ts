import { describe, expect, test } from "vitest";
import type { ChatPollDto, ConversationDto } from "@/shared/api/generated/portalApi";
import { withMyReaction, withMyVotes, withReactionsSeen } from "./optimistic";

const ME = 7;

describe("my reaction, shown before the server answers", () => {
  test("a first reaction joins its emoji's group at the end, or starts a new group at the end", () => {
    const reactions = [{ emoji: "👍", userIds: [1] }, { emoji: "❤️", userIds: [2] }];
    expect(withMyReaction(reactions, ME, "👍")).toEqual([{ emoji: "👍", userIds: [1, ME] }, { emoji: "❤️", userIds: [2] }]);
    expect(withMyReaction(reactions, ME, "😂")).toEqual([...reactions, { emoji: "😂", userIds: [ME] }]);
    expect(withMyReaction([], ME, "😂")).toEqual([{ emoji: "😂", userIds: [ME] }]);
  });

  test("a new emoji replaces my old one, and a group left empty is dropped", () => {
    const reactions = [{ emoji: "👍", userIds: [ME] }, { emoji: "❤️", userIds: [2, ME, 3] }];
    expect(withMyReaction(reactions, ME, "❤️")).toEqual([{ emoji: "❤️", userIds: [2, 3, ME] }]);
    expect(withMyReaction([{ emoji: "👍", userIds: [1, ME] }], ME, "😂")).toEqual([
      { emoji: "👍", userIds: [1] },
      { emoji: "😂", userIds: [ME] },
    ]);
  });

  test("null takes my reaction away", () => {
    expect(withMyReaction([{ emoji: "👍", userIds: [1, ME] }, { emoji: "😂", userIds: [ME] }], ME, null)).toEqual([
      { emoji: "👍", userIds: [1] },
    ]);
    expect(withMyReaction([], ME, null)).toEqual([]);
  });

  test("does not change the list it is given", () => {
    const reactions = [{ emoji: "👍", userIds: [1, ME] }];
    withMyReaction(reactions, ME, "😂");
    expect(reactions).toEqual([{ emoji: "👍", userIds: [1, ME] }]);
  });
});

describe("my votes, shown before the server answers", () => {
  const now = Date.parse("2026-11-28T08:00:00Z");
  const poll = (over: Partial<ChatPollDto> = {}): ChatPollDto => ({
    allowsMultipleChoices: true,
    allowsNewOptions: false,
    endsAt: null,
    closedAt: null,
    options: [
      { id: 1, text: "A", addedById: null, voterIds: [2, ME] },
      { id: 2, text: "B", addedById: null, voterIds: [3] },
      { id: 3, text: "C", addedById: null, voterIds: [] },
    ],
    ...over,
  });
  const voters = (result: ChatPollDto) => result.options.map((option) => option.voterIds);

  test("I am taken off what I no longer choose, kept in place where I still do, and added last where I now do", () => {
    expect(voters(withMyVotes(poll(), ME, [1, 2], now))).toEqual([[2, ME], [3, ME], []]);
    expect(voters(withMyVotes(poll(), ME, [3], now))).toEqual([[2], [3], [ME]]);
    expect(voters(withMyVotes(poll(), ME, [], now))).toEqual([[2], [3], []]);
  });

  test("a single-choice poll takes one option", () => {
    const single = poll({ allowsMultipleChoices: false });
    expect(voters(withMyVotes(single, ME, [2], now))).toEqual([[2], [3, ME], []]);
    // More than one would be refused: nothing is shown changed.
    expect(withMyVotes(single, ME, [2, 3], now)).toBe(single);
  });

  test("a poll that is over, or an option it does not have, changes nothing", () => {
    const closed = poll({ closedAt: "2026-11-28T07:00:00Z" });
    expect(withMyVotes(closed, ME, [3], now)).toBe(closed);
    const ended = poll({ endsAt: "2026-11-28T07:59:00Z" });
    expect(withMyVotes(ended, ME, [3], now)).toBe(ended);
    const open = poll();
    expect(withMyVotes(open, ME, [9], now)).toBe(open);
  });

  test("does not change the poll it is given", () => {
    const original = poll();
    withMyVotes(original, ME, [3], now);
    expect(voters(original)).toEqual([[2, ME], [3], []]);
  });
});

describe("reactions to my messages, seen before the server answers", () => {
  const conversation = { id: 1, unreadReactionCount: 3, unreadReactionMessageIds: [4, 9, 12] } as ConversationDto;

  test("the messages seen leave the list, and the count goes down by as many", () => {
    expect(withReactionsSeen(conversation, [9, 4])).toMatchObject({ unreadReactionCount: 1, unreadReactionMessageIds: [12] });
  });

  test("messages that had nothing new change nothing", () => {
    expect(withReactionsSeen(conversation, [5])).toBe(conversation);
  });
});
