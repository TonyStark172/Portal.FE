import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import type { ChatMessageSummaryDto, ChatReplyDto, ChatSystemEvent, ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { translate } from "@/shared/i18n/locale";
import { attachmentsLabel, isActiveNow, isEmojiOnly, lastActiveLabel, linkify, pinJumpTarget, previewText, recalledText, richText, systemText, type RichTextOptions } from "./messageText";

const t = (key: string) =>
  ({
    "messages.you": "Bạn",
    "messages.someone": "Một người",
    "messages.recalled": "Tin nhắn đã bị thu hồi",
    "messages.attachment.image": "[Ảnh]",
    "messages.attachment.imageMany": "[{count} ảnh]",
    "messages.system.membersAdded": "{actor} đã thêm {names} vào nhóm",
  })[key] ?? key;

const member = (userId: number, fullName: string): ConversationMemberDto => ({
  userId, fullName, avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null,
});
const members = [member(2, "Lê Văn Hùng"), member(3, "Nguyễn Văn An")];
const summary = (over: Partial<ChatMessageSummaryDto>): ChatMessageSummaryDto => ({
  id: 1, kind: "Text", senderId: 2, content: "Chào", isRecalled: false, attachmentKinds: [], systemEvent: null, eventNames: [],
  sentAt: "2026-11-24T08:00:00Z", ...over,
});

test("the list's preview names the sender in a group and oneself everywhere", () => {
  expect(previewText(summary({}), { isGroup: true, members }, 1, t)).toBe("Hùng: Chào");
  expect(previewText(summary({}), { isGroup: false, members }, 1, t)).toBe("Chào");
  expect(previewText(summary({ senderId: 1 }), { isGroup: false, members }, 1, t)).toBe("Bạn: Chào");
  expect(previewText(summary({ isRecalled: true, content: "" }), { isGroup: false, members }, 1, t)).toBe("Tin nhắn đã bị thu hồi");
  expect(previewText(summary({ content: "", attachmentKinds: ["Image", "Image"] }), { isGroup: false, members }, 1, t)).toBe("[2 ảnh]");
});

test("a line about the group says who did it to whom", () => {
  const line = { systemEvent: "MembersAdded" as const, eventNames: ["Nguyễn Văn An"], senderId: 1 };
  expect(systemText(line, members, 1, t)).toBe("Bạn đã thêm Nguyễn Văn An vào nhóm");
  expect(systemText({ ...line, senderId: 2 }, members, 1, t)).toBe("Lê Văn Hùng đã thêm Nguyễn Văn An vào nhóm");
  expect(attachmentsLabel(["Image"], t)).toBe("[Ảnh]");
});

describe("the lines about a group's roles and rules", () => {
  const vi = (key: string) => translate(key, "vi-VN");
  const people = [member(2, "Lê Văn An"), member(3, "Ngô Thị Chi"), member(4, "Trần Bình")];
  const line = (systemEvent: ChatSystemEvent, eventNames: string[], senderId: number | null = 2) =>
    systemText({ systemEvent, eventNames, senderId }, people, 1, vi);

  test("name who did it and to whom", () => {
    expect(line("DeputyAppointed", ["Lê Văn An", "Ngô Thị Chi"])).toBe("Lê Văn An đã bổ nhiệm Ngô Thị Chi làm phó nhóm");
    expect(line("DeputyDismissed", ["Lê Văn An", "Ngô Thị Chi"])).toBe("Lê Văn An đã bãi nhiệm phó nhóm Ngô Thị Chi");
    expect(line("LeadershipTransferred", ["Lê Văn An", "Trần Bình"])).toBe("Lê Văn An đã chuyển quyền trưởng nhóm cho Trần Bình");
    expect(line("LeadershipTransferredAutomatically", ["Lê Văn An", "Trần Bình"], null))
      .toBe("Trần Bình trở thành trưởng nhóm vì tài khoản của Lê Văn An đã ngừng hoạt động");
    expect(line("GroupSettingsChanged", ["Lê Văn An"])).toBe("Lê Văn An đã thay đổi quyền của thành viên");
    expect(line("GroupDissolved", ["Lê Văn An"])).toBe("Lê Văn An đã giải tán nhóm");
  });

  test("say \"Bạn\" when the reader did it", () => {
    expect(line("DeputyAppointed", ["Trần Lan", "Ngô Thị Chi"], 1)).toBe("Bạn đã bổ nhiệm Ngô Thị Chi làm phó nhóm");
    expect(line("LeadershipTransferred", ["Trần Lan", "Trần Bình"], 1)).toBe("Bạn đã chuyển quyền trưởng nhóm cho Trần Bình");
    expect(line("GroupDissolved", ["Trần Lan"], 1)).toBe("Bạn đã giải tán nhóm");
  });

  test("keep the name of someone who has left the group since", () => {
    expect(line("GroupSettingsChanged", ["Phạm Minh"], 9)).toBe("Phạm Minh đã thay đổi quyền của thành viên");
  });

  test("are the chat list's preview too", () => {
    const latest = summary({ kind: "System", systemEvent: "GroupDissolved", eventNames: ["Lê Văn An"], content: "" });
    expect(previewText(latest, { isGroup: true, members: people }, 1, vi)).toBe("Lê Văn An đã giải tán nhóm");
  });

  test("say who changed or removed the group's photo, in the thread and the chat list", () => {
    expect(line("GroupPhotoChanged", ["Lê Văn An"])).toBe("Lê Văn An đã đổi ảnh nhóm");
    expect(line("GroupPhotoChanged", ["Trần Lan"], 1)).toBe("Bạn đã đổi ảnh nhóm");
    expect(line("GroupPhotoRemoved", ["Lê Văn An"])).toBe("Lê Văn An đã xoá ảnh nhóm");
    expect(line("GroupPhotoRemoved", ["Trần Lan"], 1)).toBe("Bạn đã xoá ảnh nhóm");
    // With no name written, the actor is found among the members; one who has left keeps the name written.
    expect(line("GroupPhotoChanged", [], 3)).toBe("Ngô Thị Chi đã đổi ảnh nhóm");
    expect(line("GroupPhotoRemoved", ["Phạm Minh"], 9)).toBe("Phạm Minh đã xoá ảnh nhóm");
    const changed = summary({ kind: "System", systemEvent: "GroupPhotoChanged", eventNames: ["Lê Văn An"], content: "" });
    expect(previewText(changed, { isGroup: true, members: people }, 1, vi)).toBe("Lê Văn An đã đổi ảnh nhóm");
    const removed = summary({ kind: "System", systemEvent: "GroupPhotoRemoved", senderId: 1, eventNames: ["Trần Lan"], content: "" });
    expect(previewText(removed, { isGroup: true, members: people }, 1, vi)).toBe("Bạn đã xoá ảnh nhóm");
    expect(translate("messages.system.groupPhotoChanged", "en-US").replace("{actor}", "An")).toBe("An changed the group photo");
  });

  test("say who changed whether new members see the history, in the thread and the chat list", () => {
    expect(line("HistoryVisibilityChanged", ["Lê Văn An"])).toBe("Lê Văn An đã thay đổi quyền xem lịch sử của thành viên mới");
    expect(line("HistoryVisibilityChanged", ["Trần Lan"], 1)).toBe("Bạn đã thay đổi quyền xem lịch sử của thành viên mới");
    // One who has left keeps the name written.
    expect(line("HistoryVisibilityChanged", ["Phạm Minh"], 9)).toBe("Phạm Minh đã thay đổi quyền xem lịch sử của thành viên mới");
    const latest = summary({ kind: "System", systemEvent: "HistoryVisibilityChanged", eventNames: ["Lê Văn An"], content: "" });
    expect(previewText(latest, { isGroup: true, members: people }, 1, vi)).toBe("Lê Văn An đã thay đổi quyền xem lịch sử của thành viên mới");
    expect(translate("messages.system.historyVisibilityChanged", "en-US").replace("{actor}", "An"))
      .toBe("An changed whether new members can see earlier messages");
  });
});

describe("a line saying a message was pinned", () => {
  const vi = (key: string) => translate(key, "vi-VN");
  const reply = (over: Partial<ChatReplyDto> = {}): ChatReplyDto =>
    ({ id: 40, senderId: 3, content: "Bí mật", isRecalled: false, attachmentKinds: [], isHidden: false, ...over });
  const pin = (replyTo: ChatReplyDto | null) =>
    ({ systemEvent: "MessagePinned" as const, eventNames: [], senderId: 2, replyTo });

  test("takes the reader to the message pinned", () => {
    expect(pinJumpTarget(pin(reply()))).toBe(40);
  });

  test("says only that a message was pinned, never what, so a hidden or recalled one gives nothing away", () => {
    for (const replyTo of [reply(), reply({ isRecalled: true }), reply({ isHidden: true, content: "", senderId: null })]) {
      const text = systemText(pin(replyTo), members, 1, vi);
      expect(text).toBe("Lê Văn Hùng đã ghim một tin nhắn");
      expect(text).not.toContain("Bí mật");
    }
  });

  test("goes nowhere when the message pinned is from before the reader joined a group hiding its history, or recalled", () => {
    expect(pinJumpTarget(pin(reply({ isHidden: true, content: "", senderId: null })))).toBeNull();
    expect(pinJumpTarget(pin(reply({ isRecalled: true, content: "" })))).toBeNull();
    expect(pinJumpTarget(pin(null))).toBeNull();
    expect(pinJumpTarget({ systemEvent: "GroupRenamed", replyTo: reply() })).toBeNull();
  });
});

test("a recalled message says who recalled it when it was not its writer", () => {
  const vi = (key: string) => translate(key, "vi-VN");
  const recalled = (recalledById: number | null, senderId = 3) => recalledText({ senderId, recalledById }, members, 1, vi);
  // Its writer: as before.
  expect(recalled(null)).toBe("Tin nhắn đã bị thu hồi");
  expect(recalled(3)).toBe("Tin nhắn đã bị thu hồi");
  // A leader or deputy moderating: the reader, someone named, someone no longer in the group.
  expect(recalled(1)).toBe("Bạn đã thu hồi tin nhắn này");
  expect(recalled(2)).toBe("Tin nhắn đã bị Lê Văn Hùng thu hồi");
  expect(recalled(9)).toBe("Tin nhắn đã bị trưởng nhóm hoặc phó nhóm thu hồi");
});

test("only one to three emoji alone are drawn large", () => {
  expect(isEmojiOnly("👍")).toBe(true);
  expect(isEmojiOnly("🎉🎉")).toBe(true);
  expect(isEmojiOnly("❤️")).toBe(true);
  expect(isEmojiOnly("👍👍👍👍")).toBe(false);
  expect(isEmojiOnly("ok 👍")).toBe(false);
  expect(isEmojiOnly("123")).toBe(false);
});

test("web addresses become links and nothing else does", () => {
  const parts = linkify("Xem https://example.com/a?b=1. Cảm ơn <b>");
  expect(parts).toHaveLength(3);
  expect(parts[0]).toBe("Xem ");
  expect((parts[1] as { props: { href: string } }).props.href).toBe("https://example.com/a?b=1");
  expect(parts[2]).toBe(". Cảm ơn <b>");
});

test("someone is active while their lease runs", () => {
  const now = Date.parse("2026-11-24T08:00:00Z");
  expect(isActiveNow("2026-11-24T08:00:30Z", now)).toBe(true);
  expect(isActiveNow("2026-11-24T08:00:00Z", now)).toBe(false);
  expect(isActiveNow("2026-11-24T07:59:30Z", now)).toBe(false);
  expect(isActiveNow(null, now)).toBe(false);
});

describe("someone's presence in words", () => {
  const now = Date.parse("2026-11-24T08:00:00Z");
  const t = (key: string) => key;
  const seen = (lastActiveAt: string | null, onlineUntil: string | null = null) => ({ lastActiveAt, onlineUntil, lastSeenApprox: null });

  test("active now while the lease runs, then just now, minutes, hours, days, and nothing beyond a month", () => {
    expect(lastActiveLabel(seen("2026-11-24T07:59:50Z", "2026-11-24T08:01:50Z"), t, now)).toBe("messages.activeNow");
    // Gone idle a moment ago: the lease ended with their last activity.
    expect(lastActiveLabel(seen("2026-11-24T07:59:40Z", "2026-11-24T07:59:40Z"), t, now)).toBe("messages.lastSeen.justNow");
    expect(lastActiveLabel(seen("2026-11-24T07:30:00Z"), t, now)).toBe("messages.activeMinutesAgo".replace("{count}", "30"));
    expect(lastActiveLabel(seen("2026-11-24T04:00:00Z"), t, now)).toBe("messages.activeHoursAgo".replace("{count}", "4"));
    expect(lastActiveLabel(seen("2026-11-21T07:00:00Z"), t, now)).toBe("messages.activeDaysAgo".replace("{count}", "3"));
    expect(lastActiveLabel(seen("2026-09-01T00:00:00Z"), t, now)).toBeNull();
    expect(lastActiveLabel(seen(null), t, now)).toBeNull();
    expect(lastActiveLabel(undefined, t, now)).toBeNull();
  });

  test("hidden by privacy, only the approximate status shows, in Vietnamese and in English", () => {
    const hidden = (lastSeenApprox: "Recently" | "WithinWeek" | "WithinMonth" | "LongAgo") => ({ lastActiveAt: null, onlineUntil: null, lastSeenApprox });
    const vi = (key: string) => translate(key, "vi-VN");
    const en = (key: string) => translate(key, "en-US");
    expect(lastActiveLabel(hidden("Recently"), vi, now)).toBe("Hoạt động gần đây");
    expect(lastActiveLabel(hidden("WithinWeek"), vi, now)).toBe("Hoạt động trong tuần qua");
    expect(lastActiveLabel(hidden("WithinMonth"), vi, now)).toBe("Hoạt động trong tháng qua");
    expect(lastActiveLabel(hidden("LongAgo"), vi, now)).toBe("Hoạt động đã lâu");
    expect(lastActiveLabel(hidden("Recently"), en, now)).toBe("Active recently");
    expect(lastActiveLabel(hidden("WithinWeek"), en, now)).toBe("Active within a week");
    expect(lastActiveLabel(hidden("WithinMonth"), en, now)).toBe("Active within a month");
    expect(lastActiveLabel(hidden("LongAgo"), en, now)).toBe("Active a long time ago");
    expect(lastActiveLabel(seen("2026-11-24T07:59:40Z", "2026-11-24T07:59:40Z"), vi, now)).toBe("Vừa hoạt động");
    expect(lastActiveLabel(seen("2026-11-24T07:59:40Z", "2026-11-24T07:59:40Z"), en, now)).toBe("Active just now");
  });
});

describe("a message's text with mentions", () => {
  const draw = async (text: string, options: RichTextOptions) => (await render(<p data-testid="text">{richText(text, options)}</p>)).container;
  const mentionsIn = (container: Element) =>
    [...container.querySelectorAll("[data-mention]")].map((span) => `${span.getAttribute("data-mention")}:${span.textContent}`);

  test("draws each mention as a span of its own, the rest as written", async () => {
    const text = "Chào @Lê Bình và @all nhé";
    const container = await draw(text, { mentions: [{ userId: 2, offset: 5, length: 8 }, { userId: null, offset: 17, length: 4 }] });
    expect(mentionsIn(container)).toEqual(["2:@Lê Bình", "all:@all"]);
    expect(container.textContent).toBe(text);
    expect(container.querySelector("[data-mention='2']")?.className).toContain("font-medium");
  });

  test("leaves out ranges that do not fit the text, without failing", async () => {
    const text = "Chào @Lan";
    const container = await draw(text, {
      mentions: [
        { userId: 2, offset: 5, length: 40 },
        { userId: 3, offset: 0, length: 4 },
        { userId: 4, offset: 5, length: 4 },
        { userId: 5, offset: 6, length: 2 },
      ],
    });
    expect(mentionsIn(container)).toEqual(["4:@Lan"]);
    expect(container.textContent).toBe(text);
  });

  test("marks a mention of the reader, or of everyone, more in someone else's message", async () => {
    const text = "@Tôi và @Lan và @all";
    const mentions = [{ userId: 1, offset: 0, length: 4 }, { userId: 2, offset: 8, length: 4 }, { userId: null, offset: 16, length: 4 }];
    const theirs = await draw(text, { mentions, myId: 1, highlightMine: true });
    const marked = [...theirs.querySelectorAll("[data-mention]")].map((span) => span.className.includes("bg-accent/15"));
    expect(marked).toEqual([true, false, true]);
    const mine = await draw(text, { mentions, myId: 1 });
    expect([...mine.querySelectorAll("[data-mention]")].some((span) => span.className.includes("bg-accent/15"))).toBe(false);
  });

  test("keeps links and search marks around and inside mentions", async () => {
    const text = "@Hương xem https://a.example/x nhé";
    const container = await draw(text, { mentions: [{ userId: 2, offset: 0, length: 6 }], terms: ["huong", "xem"] });
    expect(mentionsIn(container)).toEqual(["2:@Hương"]);
    expect(container.querySelector("[data-mention] mark")?.textContent).toBe("Hương");
    expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["Hương", "xem"]);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://a.example/x");
    expect(container.textContent).toBe(text);
    // Without links (where the text is inside a button), the address stays text.
    const plain = await draw(text, { mentions: [{ userId: 2, offset: 0, length: 6 }], links: false });
    expect(plain.querySelector("a")).toBeNull();
  });
});

describe("the lines about auto-delete", () => {
  const vi = (key: string) => translate(key, "vi-VN");
  const en = (key: string) => translate(key, "en-US");
  const line = (seconds: string, senderId: number, t = vi) =>
    systemText({ systemEvent: "AutoDeleteChanged", eventNames: ["Trần Lan", seconds], senderId }, members, 1, t);

  test("say who set it and for how long, \"Bạn\" when it was the reader", () => {
    expect(line("604800", 2)).toBe("Trần Lan đã đặt tin nhắn tự xoá sau 1 tuần");
    expect(line("86400", 1)).toBe("Bạn đã đặt tin nhắn tự xoá sau 1 ngày");
    expect(line("15552000", 2)).toBe("Trần Lan đã đặt tin nhắn tự xoá sau 6 tháng");
    expect(line("31536000", 2, en)).toBe("Trần Lan set messages to auto-delete after 1 year");
  });

  test("say who turned it off", () => {
    expect(line("0", 2)).toBe("Trần Lan đã tắt tự xoá tin nhắn");
    expect(line("0", 1)).toBe("Bạn đã tắt tự xoá tin nhắn");
    expect(line("0", 2, en)).toBe("Trần Lan turned off auto-delete");
  });

  test("are the list's preview too", () => {
    const latest = summary({ kind: "System", senderId: 2, content: "", systemEvent: "AutoDeleteChanged", eventNames: ["Trần Lan", "2592000"] });
    expect(previewText(latest, { isGroup: true, members }, 1, vi)).toBe("Trần Lan đã đặt tin nhắn tự xoá sau 1 tháng");
  });
});

describe("a line saying a message was pinned, whose message has since deleted itself", () => {
  const vi = (key: string) => translate(key, "vi-VN");
  const line = { systemEvent: "MessagePinned" as const, eventNames: [], senderId: 2, replyTo: null, replyRemoved: true };

  test("says only that a message was pinned, and goes nowhere", () => {
    expect(systemText(line, members, 1, vi)).toBe("Lê Văn Hùng đã ghim một tin nhắn");
    expect(pinJumpTarget(line)).toBeNull();
  });
});
