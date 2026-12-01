import { describe, expect, test } from "vitest";
import type { ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { candidateText, mentionCandidates, mentionQuery, shiftMentions, trimMentions, validMentions, type Mention } from "./mentions";

const member = (userId: number, fullName: string, isActive = true): ConversationMemberDto => ({
  userId, fullName, avatarUrl: null, isActive, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null,
});

describe("the mentions that fit a text", () => {
  test("keep those inside it that start with @, in order, and drop the rest", () => {
    const text = "Chào @Lan và @Hùng";
    expect(validMentions(text, [
      { userId: 3, offset: 13, length: 5 },
      { userId: 2, offset: 5, length: 4 },
      { userId: 4, offset: 0, length: 4 }, // not at an "@"
      { userId: 5, offset: 13, length: 50 }, // past the end
      { userId: 6, offset: -1, length: 2 },
      { userId: 7, offset: 5, length: 0 },
    ])).toEqual([{ userId: 2, offset: 5, length: 4 }, { userId: 3, offset: 13, length: 5 }]);
  });

  test("drop one overlapping one before it, and tolerate nothing given", () => {
    expect(validMentions("@Lan Anh", [{ userId: 2, offset: 0, length: 8 }, { userId: 3, offset: 0, length: 4 }]))
      .toEqual([{ userId: 2, offset: 0, length: 8 }]);
    expect(validMentions("@a", null)).toEqual([]);
    expect(validMentions("@a", undefined)).toEqual([]);
  });
});

describe("mentions while the text changes", () => {
  const lan: Mention = { userId: 2, offset: 5, length: 4 }; // "Chào @Lan ơi"
  const text = "Chào @Lan ơi";

  test("stay before the edit, and move with the text after it", () => {
    expect(shiftMentions(text, "Chào @Lan ơi nhé", [lan], 16)).toEqual([lan]);
    expect(shiftMentions(text, "À, Chào @Lan ơi", [lan], 3)).toEqual([{ ...lan, offset: 8 }]);
    expect(shiftMentions(text, "Cho @Lan ơi", [lan], 2)).toEqual([{ ...lan, offset: 4 }]);
    // Typing right before the "@", or right after the name.
    expect(shiftMentions(text, "Chào x@Lan ơi", [lan], 6)).toEqual([{ ...lan, offset: 6 }]);
    expect(shiftMentions(text, "Chào @Lan, ơi", [lan], 9)).toEqual([lan]);
  });

  test("are dropped when the edit touches them: a letter of the name changed, deleted or typed into", () => {
    expect(shiftMentions(text, "Chào @Ln ơi", [lan], 7)).toEqual([]);
    expect(shiftMentions(text, "Chào @Lban ơi", [lan], 8)).toEqual([]);
    expect(shiftMentions(text, "Chào Lan ơi", [lan], 5)).toEqual([]);
    expect(shiftMentions(text, "Chào ơi", [lan], 5)).toEqual([]);
  });

  test("the caret settles where the edit was when the text around it repeats", () => {
    // "@An" mentioned, then "n" typed after it: deleting the mention's own "n" takes it away…
    const an: Mention = { userId: 2, offset: 0, length: 3 };
    expect(shiftMentions("@Ann", "@An", [an], 2)).toEqual([]);
    // …deleting the "n" after it does not.
    expect(shiftMentions("@Ann", "@An", [an], 3)).toEqual([an]);
  });

  test("move with the blank cut from the start of a message sent", () => {
    expect(trimMentions("  @Lan ơi  ", [{ userId: 2, offset: 2, length: 4 }])).toEqual({
      content: "@Lan ơi",
      mentions: [{ userId: 2, offset: 0, length: 4 }],
    });
  });
});

describe("the @ being typed", () => {
  test("is found at the start of the text or after a blank, with what follows it up to the caret", () => {
    expect(mentionQuery("@", 1, [])).toEqual({ at: 0, query: "" });
    expect(mentionQuery("Chào @hu", 8, [])).toEqual({ at: 5, query: "hu" });
    expect(mentionQuery("Chào\n@Văn A", 11, [])).toEqual({ at: 5, query: "Văn A" });
  });

  test("is not one in the middle of a word, across a line, inside a mention, or followed by a blank", () => {
    expect(mentionQuery("mail@cty", 8, [])).toBeNull();
    expect(mentionQuery("@an\nb", 5, [])).toBeNull();
    expect(mentionQuery("@Lan x", 6, [{ userId: 2, offset: 0, length: 4 }])).toBeNull();
    expect(mentionQuery("@ x", 3, [])).toBeNull();
    expect(mentionQuery("@an", null, [])).toBeNull();
  });
});

describe("whom @ suggests", () => {
  const members = [member(2, "Lê Văn Hùng"), member(3, "Nguyễn Thị Hương"), member(4, "Trần Đức", false), member(1, "Tôi")];
  const names = (query: string, canMentionAll = false, mentions: Mention[] = []) =>
    mentionCandidates(query, { members, myId: 1, canMentionAll, mentions }).map((c) => (c.kind === "all" ? "@all" : c.member.fullName));

  test("members matching what is typed whatever its accents, never the reader or a closed account", () => {
    expect(names("")).toEqual(["Lê Văn Hùng", "Nguyễn Thị Hương"]);
    expect(names("huong")).toEqual(["Nguyễn Thị Hương"]);
    expect(names("HÙNG")).toEqual(["Lê Văn Hùng"]);
    expect(names("duc")).toEqual([]);
    expect(names("toi")).toEqual([]);
  });

  test("names with a word starting with it first", () => {
    expect(names("h")).toEqual(["Lê Văn Hùng", "Nguyễn Thị Hương"]);
    expect(names("ng")).toEqual(["Nguyễn Thị Hương", "Lê Văn Hùng"]);
  });

  test("@all first for the leader and the deputies only, and once", () => {
    expect(names("", true)[0]).toBe("@all");
    expect(names("al", true)).toEqual(["@all"]);
    expect(names("tat ca", true)).toEqual(["@all"]);
    expect(names("", false)).not.toContain("@all");
    expect(names("", true, [{ userId: null, offset: 0, length: 4 }])).not.toContain("@all");
    expect(candidateText({ kind: "all" })).toBe("@all");
    expect(candidateText({ kind: "member", member: members[0] })).toBe("@Lê Văn Hùng");
  });
});
