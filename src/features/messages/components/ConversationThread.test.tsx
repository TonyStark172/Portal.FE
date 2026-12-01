import "@/app/globals.css";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { makeStore } from "@/core/store";
import {
  portalApi,
  type ChatAttachmentDto,
  type ChatMessageDto,
  type ConversationDto,
  type ConversationMemberDto,
  type DeleteChatMessagesCommand,
  type DeleteChatMessagesResultDto,
  type ForwardChatMessagesCommand,
  type SendChatMessageCommand,
} from "@/shared/api/generated/portalApi";
import { ALL_ALLOWED } from "../lib/groupRoles";
import { resetOutbox } from "../lib/outbox";
import { offsetFromCentre, offsetFromTop } from "../lib/scrollJump";
import { ConversationThread } from "./ConversationThread";

afterEach(() => {
  resetOutbox();
  localStorage.clear();
  vi.restoreAllMocks();
});

const ME = 1;
const member = (userId: number, fullName: string, isActive = true) =>
  ({ userId, fullName, avatarUrl: null, isActive, lastReadMessageId: 45, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null }) as ConversationMemberDto;

const DAYS = ["2026-11-20", "2026-11-21", "2026-11-22"];
/** 15 messages a day over three days, ids 1–45 oldest first, ten minutes apart; the newest answers the third. */
function message(id: number): ChatMessageDto {
  const day = DAYS[Math.floor((id - 1) / 15)];
  const minutes = ((id - 1) % 15) * 10;
  return {
    id,
    conversationId: 7,
    kind: "Text",
    senderId: id % 2 === 0 ? ME : 2,
    content: `Nội dung ${id}.`,
    sentAt: new Date(new Date(`${day}T08:00:00`).getTime() + minutes * 60_000).toISOString(),
    editedAt: null,
    isRecalled: false,
    recalledById: null,
    isForwarded: false,
    expiresAt: null,
    replyRemoved: false,
    pinnedAt: null,
    pinnedById: null,
    replyTo: id === 45 ? { id: 3, senderId: 2, content: "Nội dung 3.", isRecalled: false, attachmentKinds: [], isHidden: false } : null,
    attachments: [],
    reactions: [],
    systemEvent: null,
    eventNames: [],
    clientMessageId: null,
    poll: null,
    mentions: [],
  };
}

/** The server's copy of a message sent: id 46, sent now, with the clientMessageId it was sent with. */
const sentCopy = (body: SendChatMessageCommand): ChatMessageDto =>
  ({ ...message(1), id: 46, senderId: ME, content: body.content, sentAt: new Date().toISOString(), clientMessageId: body.clientMessageId ?? null });

type Options = {
  canWrite?: boolean;
  /** What the current user has read up to (all 45 by default). */
  lastReadMessageId?: number;
  /** Answers a message sent (by default the server's copy, as id 46). */
  send?: (body: SendChatMessageCommand) => Response | Promise<Response>;
  /** The attachments of some messages, by id (none by default). */
  attachments?: Record<number, ChatAttachmentDto[]>;
  /** The reader's messages (even ids) with a reaction from the other person new to them, the oldest first (none by default). */
  unseenReactions?: number[];
  /** The other person's messages (odd ids) that mention the reader, not seen yet, the oldest first (none by default). */
  unseenMentions?: number[];
  /** Holds the server's answer to mentions marked seen until it settles (answered at once by default). */
  mentionsSeenGate?: Promise<void>;
  /** How many conversations with unread messages the server counts for the menu (0 by default). */
  unreadConversations?: number;
  /** Makes it a group, with these of its details (its role, its rules); a direct conversation by default. */
  group?: Partial<ConversationDto>;
  /** The reader muted it. */
  muted?: boolean;
  /**
   * The server pages the messages: the latest 15 (45–31) first, a window of 11 around a message asked for, and never
   * answers for more (older, or newer than a window): a window further back stays one that does not reach the latest.
   */
  paged?: boolean;
  /** The pinned messages, as the server lists them (none by default); unpinning takes one out. */
  pinned?: number[];
  /** What the server did with messages deleted together (by default every one removed on the reader's side). */
  deleteResult?: (body: DeleteChatMessagesCommand) => DeleteChatMessagesResultDto;
};

async function openThread({
  canWrite = true, lastReadMessageId = 45, send, attachments = {}, unseenReactions = [], unseenMentions = [], mentionsSeenGate, unreadConversations = 0,
  group, muted = false, paged = false, pinned = [], deleteResult,
}: Options = {}) {
  const conversation: ConversationDto = {
    id: 7,
    isGroup: false,
    name: null,
    members: [member(2, "Trần Văn Hùng", canWrite)],
    lastMessage: null,
    // The others' messages (odd ids) after the one read.
    unreadCount: Math.ceil((45 - lastReadMessageId) / 2),
    lastReadMessageId,
    lastMessageAt: null,
    unreadReactionCount: unseenReactions.length,
    unreadReactionMessageIds: unseenReactions,
    unreadMentionCount: unseenMentions.length,
    unreadMentionMessageIds: unseenMentions,
    isMuted: muted,
    myRole: "Member",
    photoUrl: null,
    memberPermissions: ALL_ALLOWED,
    newMembersSeeHistory: true,
    dissolvedAt: null,
    autoDeleteSeconds: 0,
    ...(group && { isGroup: true, name: "Phòng IT", ...group }),
  };
  const items = Array.from({ length: 45 }, (_, i) => message(45 - i)).map((m) => ({
    ...m,
    attachments: attachments[m.id] ?? [],
    reactions: unseenReactions.includes(m.id) ? [{ emoji: "❤️", userIds: [2] }] : [],
  }));
  const reads: string[] = [];
  const reactionsSeen: number[][] = [];
  const mentionsSeen: number[][] = [];
  const reacted: { messageId: number; emoji: string | null }[] = [];
  const recalled: number[] = [];
  const unpinned: number[] = [];
  const deletes: DeleteChatMessagesCommand[] = [];
  const forwards: ForwardChatMessagesCommand[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const path = url.pathname.replace(/^.*\/api\/Conversations/, "");
    const method = input instanceof Request ? input.method : "GET";
    if (method === "POST" && path === "/7/messages") {
      const body = (await (input as Request).json()) as SendChatMessageCommand;
      return send ? send(body) : Response.json(sentCopy(body));
    }
    if (method === "PUT" && path === "/7/reactions/seen") {
      const { messageIds } = (await (input as Request).json()) as { messageIds: number[] };
      reactionsSeen.push(messageIds);
      conversation.unreadReactionMessageIds = conversation.unreadReactionMessageIds.filter((id) => !messageIds.includes(id));
      conversation.unreadReactionCount = conversation.unreadReactionMessageIds.length;
      return new Response(null, { status: 204 });
    }
    if (method === "PUT" && path === "/7/mentions/seen") {
      const { messageIds } = (await (input as Request).json()) as { messageIds: number[] };
      mentionsSeen.push(messageIds);
      await mentionsSeenGate;
      conversation.unreadMentionMessageIds = conversation.unreadMentionMessageIds.filter((id) => !messageIds.includes(id));
      conversation.unreadMentionCount = conversation.unreadMentionMessageIds.length;
      return new Response(null, { status: 204 });
    }
    if (path === "/unread-count") return Response.json(unreadConversations);
    const reaction = /^\/messages\/(\d+)\/reaction$/.exec(path);
    if (method === "PUT" && reaction) {
      const { emoji } = (await (input as Request).json()) as { emoji: string | null };
      const id = Number(reaction[1]);
      reacted.push({ messageId: id, emoji });
      const target = items.find((m) => m.id === id)!;
      target.reactions = [...target.reactions.filter((r) => !r.userIds.includes(ME)), ...(emoji ? [{ emoji, userIds: [ME] }] : [])];
      return Response.json(target);
    }
    const recall = /^\/messages\/(\d+)\/recall$/.exec(path);
    if (recall) {
      recalled.push(Number(recall[1]));
      return new Response(null, { status: 204 });
    }
    const reactors = /^\/messages\/(\d+)\/reactions$/.exec(path);
    if (reactors) {
      const target = items.find((m) => m.id === Number(reactors[1]))!;
      return Response.json(target.reactions.flatMap((r) => r.userIds.map((userId) => ({
        userId, fullName: userId === ME ? "Tôi" : "Trần Văn Hùng", avatarUrl: null, emoji: r.emoji, reactedAt: "2026-11-22T09:00:00Z",
      }))));
    }
    if (method === "PUT" && path === "/7/read") {
      reads.push(url.search);
      return new Response(null, { status: 204 });
    }
    if (path === "/7") return Response.json(conversation);
    if (path === "/7/messages" && paged) {
      const around = Number(url.searchParams.get("around"));
      if (url.searchParams.has("before") || url.searchParams.has("after")) return new Promise<Response>(() => {});
      if (!around) return Response.json({ items: items.filter((m) => m.id > 30), nextBefore: 31, nextAfter: null });
      const window = items.filter((m) => Math.abs(m.id - around) <= 5);
      const newest = window[0].id;
      const oldest = window.at(-1)!.id;
      return Response.json({ items: window, nextBefore: oldest > 1 ? oldest : null, nextAfter: newest < 45 ? newest : null });
    }
    if (path === "/7/messages") return Response.json({ items, nextBefore: null, nextAfter: null });
    const pin = /^\/messages\/(\d+)\/pin$/.exec(path);
    if (method === "DELETE" && pin) {
      const id = Number(pin[1]);
      unpinned.push(id);
      pinned.splice(pinned.indexOf(id), 1);
      return new Response(null, { status: 204 });
    }
    if (path === "/7/pinned") {
      return Response.json(pinned.map((id) => ({ ...items.find((m) => m.id === id)!, pinnedAt: "2026-11-22T09:00:00Z", pinnedById: 2 })));
    }
    if (method === "POST" && path === "/7/messages/delete") {
      const body = (await (input as Request).json()) as DeleteChatMessagesCommand;
      deletes.push(body);
      const result = deleteResult?.(body) ?? { recalled: [], hidden: body.messageIds, refused: [] };
      // Kept so by the server: read again, they stay so.
      for (const id of result.hidden) items.splice(items.findIndex((m) => m.id === id), 1);
      for (const id of result.recalled) Object.assign(items.find((m) => m.id === id)!, { isRecalled: true, recalledById: ME, content: "" });
      return Response.json(result);
    }
    if (method === "POST" && path === "/7/messages/forward") {
      forwards.push((await (input as Request).json()) as ForwardChatMessagesCommand);
      return Response.json([9]);
    }
    // The conversations to forward to.
    if (path === "") {
      return Response.json({ items: [{ ...conversation, id: 9, isGroup: true, name: "Phòng Kế toán", unreadCount: 0 }], nextCursor: null });
    }
    return new Response(null, { status: 204 });
  });
  const store = makeStore();
  await render(
    <Provider store={store}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <ConversationThread conversationId={7} myId={ME} onBack={() => {}} onLeft={() => {}} />
      </div>
    </Provider>,
  );
  await expect.element(page.getByText("Nội dung 45.")).toBeVisible();
  const scroller = document.querySelector<HTMLElement>("[data-day]")!.closest<HTMLElement>(".overflow-y-auto")!;
  return { scroller, store, reads, reactionsSeen, mentionsSeen, reacted, recalled, unpinned, pinned, deletes, forwards };
}

const frames = async (count = 2) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};
const row = (id: number) => document.getElementById(`message-${id}`)!;
const toLatest = () => page.getByRole("button", { name: /^Đến tin nhắn mới nhất/ });
const toMention = () => page.getByRole("button", { name: /^Đến lượt nhắc tiếp theo/ });
const MARK_MENTIONS_SEEN = "Đánh dấu đã xem tất cả lượt nhắc";

describe("the day labels of a thread", () => {
  test("stay at the top of the view while their day is in it, over its messages", async () => {
    const { scroller } = await openThread();
    const day = (key: string) => document.querySelector<HTMLElement>(`[data-day="${key}"]`)!;
    const label = (key: string) => day(key).querySelector<HTMLElement>("[data-testid=day-label]")!;
    const middle = DAYS[1];

    // The middle day's box begins 200px above the view.
    const view = scroller.getBoundingClientRect();
    scroller.scrollTop += day(middle).getBoundingClientRect().top - (view.top - 200);
    await frames();

    const top = label(middle).getBoundingClientRect().top;
    expect(top).toBeGreaterThanOrEqual(view.top);
    expect(top).toBeLessThan(view.top + 16);
    // The day before is out of view, its label with it.
    expect(label(DAYS[0]).getBoundingClientRect().bottom).toBeLessThanOrEqual(view.top + 1);
    // Each day's messages are still in order under one label.
    expect(day(middle).querySelectorAll("[data-message-id]")).toHaveLength(15);
    expect(document.querySelectorAll("[data-testid=day-label]")).toHaveLength(3);
  });
});

describe("a jump to a quoted message", () => {
  test("lights it up once the scrolling has settled, and the way down goes back to where the reader was first", async () => {
    const { scroller } = await openThread();
    // Not quite at the bottom: a place worth coming back to.
    scroller.scrollTop = -60;
    await frames();
    const litAt: number[] = [];
    const watcher = new MutationObserver(() => {
      if (row(3).classList.contains("message-highlight") && litAt.length === 0) litAt.push(scroller.scrollTop);
    });
    watcher.observe(row(3), { attributes: true, attributeFilter: ["class"] });

    await page.getByRole("button", { name: /Nội dung 3\./ }).click();
    await vi.waitUntil(() => litAt.length > 0, { timeout: 3_000 });
    watcher.disconnect();
    // Lit up where the scrolling ended, not while it was still on its way; the list starts just above it, so it is as
    // near the middle as it goes.
    expect(litAt[0]).toBeLessThan(-1000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(scroller.scrollTop).toBe(litAt[0]);
    expect(Math.abs(offsetFromCentre(scroller, row(3)))).toBeLessThan(scroller.clientHeight / 2);

    await toLatest().click();
    await vi.waitUntil(() => row(45).classList.contains("message-highlight"), { timeout: 3_000 });
    const view = scroller.getBoundingClientRect();
    expect(row(45).getBoundingClientRect().bottom).toBeLessThanOrEqual(view.bottom + 1);
    // Back where the reader was, and nothing left to go back to: the way down is no longer offered.
    await expect.element(toLatest()).not.toBeInTheDocument();
  });

  test("forgets where the reader jumped from once they have scrolled back past it themselves", async () => {
    const { scroller } = await openThread();
    scroller.scrollTop = -60;
    await frames();
    await page.getByRole("button", { name: /Nội dung 3\./ }).click();
    await vi.waitUntil(() => row(3).classList.contains("message-highlight"), { timeout: 3_000 });
    await expect.element(toLatest()).toBeVisible();

    scroller.scrollTop = 0;
    await expect.element(toLatest()).not.toBeInTheDocument();
  });
});

describe("files dragged onto a thread", () => {
  const withFile = () => {
    const data = new DataTransfer();
    data.items.add(new File(["png"], "anh.png", { type: "image/png" }));
    return data;
  };
  const drag = (target: Element, type: string, dataTransfer: DataTransfer) =>
    target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  const overlay = () => page.getByTestId("drop-overlay");

  test("show where to drop them over the whole thread, until they leave it", async () => {
    const { scroller } = await openThread();
    const data = withFile();
    drag(scroller, "dragenter", data);
    await expect.element(overlay()).toBeVisible();
    await expect.element(overlay()).toHaveTextContent("Thả tệp vào đây để gửi");
    expect(document.querySelector("[data-testid=drop-overlay]")!.getAttribute("aria-hidden")).toBe("true");

    // Into a message and out of the list: still over the thread.
    drag(row(45), "dragenter", data);
    drag(scroller, "dragleave", data);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(overlay()).toBeVisible();
    drag(row(45), "dragleave", data);
    await expect.element(overlay()).not.toBeInTheDocument();
  });

  test("stop showing it when the drag goes without a word (left the window)", async () => {
    const { scroller } = await openThread();
    drag(scroller, "dragenter", withFile());
    await expect.element(overlay()).toBeVisible();
    await expect.element(overlay(), { timeout: 2_000 }).not.toBeInTheDocument();
  });

  test("ignore dragged text", async () => {
    const { scroller } = await openThread();
    const text = new DataTransfer();
    text.setData("text/plain", "chữ");
    drag(scroller, "dragenter", text);
    drag(scroller, "dragover", text);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(overlay()).not.toBeInTheDocument();
  });

  test("dropped, go to the box to be sent", async () => {
    const { scroller } = await openThread();
    vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
    const data = withFile();
    drag(scroller, "dragenter", data);
    drag(row(44), "drop", data);
    await expect.element(overlay()).not.toBeInTheDocument();
    await expect.element(page.getByRole("img", { name: "anh.png" })).toBeVisible();
  });

  test("are not taken where the user cannot write", async () => {
    const { scroller } = await openThread({ canWrite: false });
    drag(scroller, "dragenter", withFile());
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(overlay()).not.toBeInTheDocument();
  });
});

describe("a message sent from the thread", () => {
  const box = () => page.getByRole("textbox", { name: "Nhập tin nhắn…" });

  test("shows at once with a clock, at the latest messages, until the server's copy replaces it", async () => {
    let answer = () => {};
    const { scroller } = await openThread({
      send: (body) => new Promise<Response>((resolve) => (answer = () => resolve(Response.json(sentCopy(body))))),
    });
    scroller.scrollTop = -300;
    await frames();

    await box().fill("Tin mới");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Tin mới")).toBeVisible();
    const pending = document.querySelector<HTMLElement>("[data-message-id^='-']")!;
    expect(pending.querySelector("[role=status]")?.getAttribute("aria-label")).toBe("Đang gửi…");
    // No actions on it: nothing of it may reach the server before it exists there.
    expect(pending.querySelector("[data-action]")).toBeNull();
    // Sending brings the view down to it.
    await frames();
    expect(Math.abs(scroller.scrollTop)).toBeLessThan(2);

    answer();
    await vi.waitUntil(() => document.getElementById("message-46") !== null);
    // The same row, now the server's: no clock, its actions back.
    expect(row(46)).toBe(pending);
    expect(row(46).querySelector("[role=status]")).toBeNull();
    expect(row(46).querySelector("[data-action]")).not.toBeNull();
    expect(Math.abs(scroller.scrollTop)).toBeLessThan(2);
  });

  test("refused, says so; sent again it is replaced, or thrown away it goes", async () => {
    let fail = true;
    const sent: SendChatMessageCommand[] = [];
    await openThread({
      send: (body) => {
        sent.push(body);
        return fail
          ? new Response(null, { status: 500 })
          : Response.json(sentCopy(body));
      },
    });

    await box().fill("Lần một");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Chưa gửi được")).toBeVisible();
    // The box is free all along.
    await expect.element(box()).toHaveValue("");

    fail = false;
    await page.getByRole("button", { name: "Thử lại" }).click();
    await vi.waitUntil(() => row(46) !== null);
    await expect.element(page.getByText("Chưa gửi được")).not.toBeInTheDocument();
    expect(document.querySelector("[data-message-id^='-']")).toBeNull();
    expect(sent.map((body) => body.clientMessageId)).toEqual([sent[0].clientMessageId, sent[0].clientMessageId]);

    fail = true;
    await box().fill("Lần hai");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Chưa gửi được")).toBeVisible();
    await page.getByRole("button", { name: "Xoá" }).click();
    await expect.element(page.getByText("Lần hai")).not.toBeInTheDocument();
    expect(sent).toHaveLength(3);
  });
});

describe("a thread with unread messages", () => {
  test("marks them read up to the newest in view, once the page is looked at", async () => {
    let focused = false;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    // The others' messages 41, 43 and 45 are unread, all in view at the latest messages.
    const { reads } = await openThread({ lastReadMessageId: 40 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reads).toEqual([]);

    focused = true;
    window.dispatchEvent(new Event("focus"));
    await vi.waitUntil(() => reads.length > 0);
    expect(reads).toEqual(["?upToMessageId=45"]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reads).toHaveLength(1);
  });
});

describe("reactions new to the reader in a thread", () => {
  test("are marked seen as their messages come into view, and the heart takes the reader to the oldest left", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => true);
    // 44 is in view at the latest messages, 20 far above.
    const { reactionsSeen } = await openThread({ unseenReactions: [20, 44] });
    const heart = page.getByRole("button", { name: /^Cảm xúc mới/ });

    await vi.waitUntil(() => reactionsSeen.length > 0);
    expect(reactionsSeen).toEqual([[44]]);
    // Its reactions grow once as they are seen.
    await vi.waitUntil(() => row(44).querySelector(".reaction-pop") !== null);
    await expect.element(heart).toHaveAccessibleName("Cảm xúc mới: 1");

    await heart.click();
    await vi.waitUntil(() => reactionsSeen.length > 1);
    expect(reactionsSeen[1]).toEqual([20]);
    await expect.element(heart).not.toBeInTheDocument();
  });
});

describe("mentions of the reader in a thread", () => {
  test("are marked seen as their messages come into view, at once where they are kept, and the @ takes the reader to the oldest left", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => true);
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    // 43 is in view at the latest messages, 21 far above.
    const { mentionsSeen } = await openThread({ unseenMentions: [21, 43], mentionsSeenGate: gate });

    await vi.waitUntil(() => mentionsSeen.length > 0);
    expect(mentionsSeen).toEqual([[43]]);
    // Before the server has answered.
    await expect.element(toMention()).toHaveAccessibleName("Đến lượt nhắc tiếp theo: 1");
    answer();

    await toMention().click();
    await vi.waitUntil(() => mentionsSeen.length > 1);
    expect(mentionsSeen[1]).toEqual([21]);
    await expect.element(toMention()).not.toBeInTheDocument();
  });

  test("the @'s menu marks every mention new to the reader as seen", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { mentionsSeen } = await openThread({ unseenMentions: [21, 31] });
    await expect.element(toMention()).toHaveAccessibleName("Đến lượt nhắc tiếp theo: 2");
    await toMention().click({ button: "right" });
    await page.getByRole("menuitem", { name: MARK_MENTIONS_SEEN }).click();
    // At once, before the server answers.
    await expect.element(toMention()).not.toBeInTheDocument();
    await vi.waitUntil(() => mentionsSeen.length > 0);
    expect(mentionsSeen).toEqual([[21, 31]]);
  });

  for (const muted of [true, false]) {
    test(muted
      ? "a muted conversation whose unread mentions are all seen leaves the menu's count at once"
      : "an unmuted conversation stays in the menu's count while it has unread messages, its mentions seen or not", async () => {
      vi.spyOn(document, "hasFocus").mockImplementation(() => false);
      let answer!: () => void;
      const gate = new Promise<void>((resolve) => (answer = resolve));
      const { store } = await openThread({ lastReadMessageId: 30, muted, unseenMentions: [21, 31], mentionsSeenGate: gate, unreadConversations: 3 });
      const counted = () => portalApi.endpoints.getUnreadConversationCount.select(undefined)(store.getState() as never).data;
      const subscription = store.dispatch(portalApi.endpoints.getUnreadConversationCount.initiate(undefined));
      await vi.waitUntil(() => counted() === 3);

      await toMention().click({ button: "right" });
      await page.getByRole("menuitem", { name: MARK_MENTIONS_SEEN }).click();
      await expect.element(toMention()).not.toBeInTheDocument();
      if (muted) await vi.waitUntil(() => counted() === 2);
      else {
        await frames(3);
        expect(counted()).toBe(3);
      }
      answer();
      subscription.unsubscribe();
    });
  }
});

describe("the images of a thread", () => {
  const photo = (id: string): ChatAttachmentDto =>
    ({ id, kind: "Image", fileName: `${id}.png`, contentType: "image/png", size: 10, width: 800, height: 600, preview: null });

  test("open in a viewer that goes through them in the order they were sent, and back to their message", async () => {
    await openThread({ attachments: { 40: [photo("p1")], 43: [photo("p2")], 45: [photo("p3")] } });
    await page.getByRole("button", { name: "Xem ảnh p2.png" }).click();
    const viewer = page.getByRole("dialog", { name: "Trình xem ảnh" });
    await expect.element(viewer).toBeVisible();
    await expect.element(page.getByTestId("media-position")).toHaveTextContent("2 / 3");

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(page.getByTestId("media-position")).toHaveTextContent("1 / 3");
    await expect.element(page.getByTestId("media-stage").getByRole("img")).toHaveAccessibleName("p1.png");

    await viewer.getByRole("button", { name: "Xem trong đoạn chat" }).click();
    await expect.element(viewer).not.toBeInTheDocument();
    await vi.waitUntil(() => row(40).classList.contains("message-highlight"), { timeout: 3_000 });
  });
});

describe("the bubbles of a thread", () => {
  test("each person's run ends in a tail; the reader's own say they were seen by the other", async () => {
    await openThread();
    // The two write in turn: every message is a run of its own, so each ends in a tail.
    await vi.waitUntil(() => row(44).querySelector("[data-bubble]") !== null);
    for (const id of [43, 44]) expect(row(id).querySelector("[data-bubble]")!.hasAttribute("data-tail")).toBe(true);
    expect(row(43).querySelector("[data-bubble]")!.getAttribute("data-side")).toBe("in");
    expect(row(44).querySelector("[data-bubble]")!.getAttribute("data-side")).toBe("out");
    // The other read up to 45: the reader's 44 is seen (✓✓); theirs carry no tick.
    expect(row(44).querySelector("[data-status]")!.getAttribute("data-status")).toBe("read");
    expect(row(44).querySelector("[data-status]")!.getAttribute("aria-label")).toBe("Đã xem");
    expect(row(43).querySelector("[data-status]")).toBeNull();
    // What the newest answers stays above its bubble.
    const quote = [...row(45).querySelectorAll("button")].find((button) => button.textContent?.startsWith("Trả lời Trần Văn Hùng"))!;
    expect(quote).toBeDefined();
    expect(row(45).querySelector("[data-bubble]")!.contains(quote)).toBe(false);
  });
});

describe("reacting in a thread, as on Telegram", () => {
  test("a right click on a message opens its menu with the reaction strip; picking reacts, and its chip shows", async () => {
    const { reacted } = await openThread();
    await page.getByText("Nội dung 43.").click({ button: "right" });
    const strip = page.getByRole("toolbar", { name: "Bày tỏ cảm xúc" });
    await expect.element(strip).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Trả lời" })).toBeVisible();
    await strip.getByRole("button", { name: "Bày tỏ 😮" }).click();
    await vi.waitUntil(() => reacted.length > 0);
    expect(reacted).toEqual([{ messageId: 43, emoji: "😮" }]);
    await vi.waitUntil(() => row(43).querySelector('[data-reaction="😮"]') !== null);
    await expect.element(page.getByRole("toolbar")).not.toBeInTheDocument();
  });

  test("a double click on a message answers it", async () => {
    await openThread();
    expect(page.getByText("Nội dung 43.", { exact: true }).query()).toBeNull();
    await page.getByText("Nội dung 43.").dblClick();
    // The box now says what it answers.
    await expect.poll(() => page.getByText("Nội dung 43.", { exact: true }).elements().length).toBe(1);
    await expect.poll(() => page.getByText("Trả lời Trần Văn Hùng").elements().length).toBe(2);
  });

  test("a right click on a chip lists who chose it, and the full list opens on its tab", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    await openThread({ unseenReactions: [44] });
    await page.getByRole("button", { name: /^❤️ 1/ }).click({ button: "right" });
    const menu = page.getByTestId("reactors-menu");
    await expect.element(menu.getByText("Trần Văn Hùng")).toBeVisible();
    await page.getByRole("menuitem", { name: "Xem tất cả cảm xúc" }).click();
    await expect.element(page.getByRole("tab", { name: "❤️: 1" })).toHaveAttribute("aria-selected", "true");
  });

  test("the heart's menu marks every reaction new to the reader as seen", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { reactionsSeen } = await openThread({ unseenReactions: [20, 30] });
    const heart = page.getByRole("button", { name: /^Cảm xúc mới/ });
    await expect.element(heart).toHaveAccessibleName("Cảm xúc mới: 2");
    await heart.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Đánh dấu đã xem tất cả" }).click();
    // At once, before the server answers.
    await expect.element(heart).not.toBeInTheDocument();
    await vi.waitUntil(() => reactionsSeen.length > 0);
    expect(reactionsSeen).toEqual([[20, 30]]);
  });
});

describe("a group thread, by the reader's role", () => {
  // Hùng (the odd messages) is a deputy of the group.
  const deputy = { ...member(2, "Trần Văn Hùng"), role: "Deputy" as const };

  test("the leader recalls a deputy's message, after a confirmation that names whose it is", async () => {
    const { recalled } = await openThread({ group: { myRole: "Leader", members: [deputy] } });
    await page.getByText("Nội dung 43.").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Thu hồi với mọi người" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("Tin nhắn của Trần Văn Hùng sẽ bị thu hồi với mọi người trong nhóm.");
    await dialog.getByRole("button", { name: "Thu hồi với mọi người" }).click();
    await vi.waitUntil(() => recalled.length > 0);
    expect(recalled).toEqual([43]);
  });

  test("a deputy is not offered to recall another deputy's message", async () => {
    await openThread({ group: { myRole: "Deputy", members: [deputy] } });
    await page.getByText("Nội dung 43.").click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Sao chép" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Thu hồi với mọi người" }).query()).toBeNull();
  });

  const NOTHING_TO_SEND = { ...ALL_ALLOWED, sendMessages: false, sendPhotos: false, sendVideos: false, sendFiles: false, sendPolls: false };

  test("a member who may send nothing sees why instead of the box, and nothing to reply with", async () => {
    await openThread({ group: { myRole: "Member", members: [deputy], memberPermissions: NOTHING_TO_SEND } });
    await expect.element(page.getByRole("status").filter({ hasText: "Trưởng nhóm" }))
      .toHaveTextContent("Trưởng nhóm đã tắt quyền gửi tin nhắn của thành viên");
    expect(page.getByRole("textbox", { name: "Nhập tin nhắn…" }).query()).toBeNull();
    await page.getByText("Nội dung 43.").click({ button: "right" });
    // Reacting still works there.
    await expect.element(page.getByRole("toolbar", { name: "Bày tỏ cảm xúc" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Trả lời" }).query()).toBeNull();
  });

  test("a deputy is not limited by what members may do: the box, replying, reacting and pinning stay", async () => {
    await openThread({ group: { myRole: "Deputy", members: [deputy], memberPermissions: { ...NOTHING_TO_SEND, sendReactions: false, pinMessages: false } } });
    await expect.element(page.getByRole("textbox", { name: "Nhập tin nhắn…" })).toBeEnabled();
    await page.getByText("Nội dung 43.").click({ button: "right" });
    await expect.element(page.getByRole("toolbar", { name: "Bày tỏ cảm xúc" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Trả lời" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Ghim" })).toBeVisible();
  });

  test("a member who may send only files can still reply (with a file), but types no text", async () => {
    await openThread({ group: { myRole: "Member", members: [deputy], memberPermissions: { ...ALL_ALLOWED, sendMessages: false } } });
    await expect.element(page.getByRole("textbox", { name: "Nhập tin nhắn…" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Đính kèm ảnh, video hoặc tệp" })).toBeVisible();
    await page.getByText("Nội dung 43.").click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Trả lời" })).toBeVisible();
  });

  test("a member who may not react gets no reaction strip, nor the button for it", async () => {
    await openThread({ group: { myRole: "Member", members: [deputy], memberPermissions: { ...ALL_ALLOWED, sendReactions: false } } });
    await page.getByText("Nội dung 43.").hover();
    expect(row(43).querySelector("[data-action=react]")).toBeNull();
    await page.getByText("Nội dung 43.").click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Trả lời" })).toBeVisible();
    expect(page.getByRole("toolbar").query()).toBeNull();
  });

  test("a member who may not pin is not offered to", async () => {
    await openThread({ group: { myRole: "Member", members: [deputy], memberPermissions: { ...ALL_ALLOWED, pinMessages: false } } });
    await page.getByText("Nội dung 43.").click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Sao chép" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Ghim" }).query()).toBeNull();
  });

  test("files are not taken by the thread where members may send none", async () => {
    const { scroller } = await openThread({
      group: { myRole: "Member", members: [deputy], memberPermissions: { ...ALL_ALLOWED, sendPhotos: false, sendVideos: false, sendFiles: false } },
    });
    const data = new DataTransfer();
    data.items.add(new File(["png"], "anh.png", { type: "image/png" }));
    scroller.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: data }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(page.getByTestId("drop-overlay")).not.toBeInTheDocument();
  });

  test("a dissolved group is history only: a notice instead of the box, and nothing to react with", async () => {
    await openThread({ group: { myRole: "Leader", members: [deputy], dissolvedAt: "2026-11-23T08:00:00Z" } });
    await expect.element(page.getByRole("status").filter({ hasText: "giải tán" }))
      .toHaveTextContent("Nhóm đã giải tán. Bạn chỉ xem lại được tin nhắn cũ.");
    await page.getByText("Nội dung 43.").click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Sao chép" })).toBeVisible();
    expect(page.getByRole("toolbar").query()).toBeNull();
    expect(page.getByRole("menuitem", { name: "Thu hồi với mọi người" }).query()).toBeNull();
    expect(page.getByRole("menuitem", { name: "Ghim" }).query()).toBeNull();
  });
});

describe("the corner buttons of a thread, as on Telegram", () => {
  const goDown = () => document.querySelector<HTMLElement>("[data-testid=go-down]")!;
  const heart = () => document.querySelector<HTMLElement>("[data-testid=unseen-reactions]")!;
  const mention = () => document.querySelector<HTMLElement>("[data-testid=unseen-mentions]")!;
  const shown = (button: HTMLElement) => button.closest(".chat-corner")!.hasAttribute("data-visible");
  const highlighted = () => [...document.querySelectorAll<HTMLElement>(".message-highlight")].map((element) => Number(element.dataset.messageId));

  test("the way down shows 300px above the latest message and fades out at it; hidden, it is out of reach", async () => {
    const { scroller } = await openThread();
    // There all along, but hidden: not offered, not focusable.
    expect(goDown()).not.toBeNull();
    expect(shown(goDown())).toBe(false);
    expect(goDown().closest("[inert]")).not.toBeNull();
    goDown().focus();
    expect(document.activeElement).not.toBe(goDown());
    expect(toLatest().query()).toBeNull();

    scroller.scrollTop = -299;
    await frames(3);
    expect(shown(goDown())).toBe(false);
    scroller.scrollTop = -300;
    await expect.element(toLatest()).toBeVisible();
    expect(goDown().closest("[inert]")).toBeNull();
    // 48px, 8px above the box to write in.
    const button = goDown().getBoundingClientRect();
    expect(button.width).toBeCloseTo(48, 1);
    const composer = page.getByRole("textbox", { name: "Nhập tin nhắn…" }).element().closest("form")!.parentElement!.getBoundingClientRect();
    await vi.waitUntil(() => Math.abs(composer.top - 8 - goDown().getBoundingClientRect().bottom) < 1.5);

    scroller.scrollTop = 0;
    await expect.element(toLatest()).not.toBeInTheDocument();
    expect(shown(goDown())).toBe(false);
  });

  test("the way down stays at the bottom of a window that does not reach the latest messages, and a press goes back", async () => {
    const { scroller } = await openThread({ paged: true });
    // Not quite at the bottom: a place worth coming back to.
    scroller.scrollTop = -60;
    await frames();
    // 3 is not loaded: the window around it is read.
    await page.getByRole("button", { name: /Nội dung 3\./ }).click();
    await vi.waitUntil(() => document.getElementById("message-3") !== null && document.getElementById("message-45") === null);
    scroller.scrollTop = 0;
    await frames(3);
    await expect.element(toLatest()).toBeVisible();

    // Back to where the reader was, read again (it is not loaded either), and there the way down goes.
    await toLatest().click();
    await vi.waitUntil(() => document.getElementById("message-45") !== null);
    await expect.element(toLatest()).not.toBeInTheDocument();
  });

  test("the way down shows how many are unread, grey when the conversation is muted", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { scroller } = await openThread({ lastReadMessageId: 30 });
    scroller.scrollTop = -400;
    await expect.element(toLatest()).toHaveAccessibleName("Đến tin nhắn mới nhất. Chưa đọc: 8");
    const badge = goDown().querySelector<HTMLElement>("[class*=rounded-full]")!;
    expect(badge.textContent).toContain("8");
    expect(badge.className).toContain("bg-accent");
    expect(badge.getBoundingClientRect().height).toBeCloseTo(24, 1);
  });

  test("a muted conversation's count is grey; none unread, no count", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { scroller } = await openThread({ lastReadMessageId: 30, muted: true });
    scroller.scrollTop = -400;
    await expect.element(toLatest()).toBeVisible();
    expect(goDown().querySelector<HTMLElement>("[data-muted]")!.className).toContain("bg-muted");
  });

  test("with nothing unread, the way down has no count", async () => {
    const { scroller } = await openThread();
    scroller.scrollTop = -400;
    await expect.element(toLatest()).toHaveAccessibleName("Đến tin nhắn mới nhất");
    expect(goDown().textContent).toBe("");
  });

  test("a press goes back where the reader jumped from first, then to the first unread message, then to the latest", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    // The others' 21–45 (13 of them) are unread: "New messages" is above 21.
    const { scroller } = await openThread({ lastReadMessageId: 20 });
    scroller.scrollTop = -60;
    await frames();
    await page.getByRole("button", { name: /Nội dung 3\./ }).click();
    await vi.waitUntil(() => row(3).classList.contains("message-highlight"), { timeout: 3_000 });

    // The way back first, although the first unread is below the view too.
    await toLatest().click();
    await vi.waitUntil(() => row(45).classList.contains("message-highlight"), { timeout: 3_000 });

    // From the top of the thread: to the first unread, at the top of the view (under the line), not lit up.
    scroller.scrollTop = -scroller.scrollHeight;
    await expect.element(toLatest()).toBeVisible();
    await toLatest().click();
    await vi.waitUntil(() => Math.abs(offsetFromTop(scroller, row(21), 72)) < 1, { timeout: 3_000 });
    expect(page.getByTestId("new-messages").query()).not.toBeNull();
    await frames(3);
    expect(highlighted()).not.toContain(21);

    // It is in view now: the next press goes on to the latest message.
    await toLatest().click();
    await vi.waitUntil(() => Math.abs(scroller.scrollTop) < 1, { timeout: 3_000 });
    await expect.element(toLatest()).not.toBeInTheDocument();
  });

  test("with one unread message a press goes straight to the latest", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { scroller } = await openThread({ lastReadMessageId: 44 });
    scroller.scrollTop = -scroller.scrollHeight;
    await expect.element(toLatest()).toBeVisible();
    await toLatest().click();
    await vi.waitUntil(() => Math.abs(scroller.scrollTop) < 1, { timeout: 3_000 });
  });

  test("the heart goes on to the next reaction at each press, before any is seen, and leaves no way back", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { scroller, reactionsSeen } = await openThread({ unseenReactions: [20, 30] });
    // Not at the very bottom: a place a jump would remember.
    scroller.scrollTop = -60;
    await frames();
    expect(shown(heart())).toBe(true);
    // The heart takes the way down's place while that is hidden, and moves up a slot (48px + 10px) when it shows.
    const offset = () => goDown().getBoundingClientRect().top - heart().getBoundingClientRect().top;
    await vi.waitUntil(() => Math.abs(offset()) < 1);

    await page.getByRole("button", { name: /^Cảm xúc mới/ }).click();
    await vi.waitUntil(() => row(20).classList.contains("message-highlight"), { timeout: 3_000 });
    await expect.element(toLatest()).toBeVisible();
    await vi.waitUntil(() => Math.abs(offset() - 58) < 1);

    await page.getByRole("button", { name: /^Cảm xúc mới/ }).click();
    await vi.waitUntil(() => row(30).classList.contains("message-highlight"), { timeout: 3_000 });
    expect(reactionsSeen).toEqual([]);

    // The way down goes to the latest message: the heart left nothing to come back to.
    await toLatest().click();
    await vi.waitUntil(() => Math.abs(scroller.scrollTop) < 1, { timeout: 3_000 });
    await frames(3);
    expect(highlighted().filter((id) => id !== 20 && id !== 30)).toEqual([]);
  });

  test("the @ is not offered without mentions new to the reader", async () => {
    const { scroller } = await openThread();
    scroller.scrollTop = -400;
    await expect.element(toLatest()).toBeVisible();
    expect(shown(mention())).toBe(false);
    expect(mention().closest("[inert]")).not.toBeNull();
    expect(toMention().query()).toBeNull();
  });

  test("from the bottom: the way down, the @, the heart, each a slot higher for every one shown below it", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { scroller } = await openThread({ unseenReactions: [20, 30], unseenMentions: [21, 31] });
    scroller.scrollTop = -60;
    await frames();
    expect(shown(goDown())).toBe(false);
    expect(shown(mention())).toBe(true);
    expect(shown(heart())).toBe(true);
    const above = (button: HTMLElement) => goDown().getBoundingClientRect().top - button.getBoundingClientRect().top;
    // The way down hidden: the @ takes its place, the heart a slot (48px + 10px) above.
    await vi.waitUntil(() => Math.abs(above(mention())) < 1 && Math.abs(above(heart()) - 58) < 1);

    scroller.scrollTop = -400;
    await expect.element(toLatest()).toBeVisible();
    await vi.waitUntil(() => Math.abs(above(mention()) - 58) < 1 && Math.abs(above(heart()) - 116) < 1);

    // As large as the others, with how many on an accent badge.
    expect(mention().getBoundingClientRect().width).toBeCloseTo(48, 1);
    await expect.element(toMention()).toHaveAccessibleName("Đến lượt nhắc tiếp theo: 2");
    const badge = mention().querySelector<HTMLElement>("[class*=rounded-full]")!;
    expect(badge.textContent).toContain("2");
    expect(badge.className).toContain("bg-accent");
  });

  test("the @ goes to the oldest mention, centred, and on to the next at each press, before any is seen, and leaves no way back", async () => {
    vi.spyOn(document, "hasFocus").mockImplementation(() => false);
    const { scroller, mentionsSeen } = await openThread({ unseenMentions: [21, 31] });
    // Not at the very bottom: a place a jump would remember.
    scroller.scrollTop = -60;
    await frames();

    await toMention().click();
    await vi.waitUntil(() => row(21).classList.contains("message-highlight"), { timeout: 3_000 });
    expect(Math.abs(offsetFromCentre(scroller, row(21)))).toBeLessThan(2);

    await toMention().click();
    await vi.waitUntil(() => row(31).classList.contains("message-highlight"), { timeout: 3_000 });
    expect(mentionsSeen).toEqual([]);

    // The way down goes to the latest message: the @ left nothing to come back to.
    await toLatest().click();
    await vi.waitUntil(() => Math.abs(scroller.scrollTop) < 1, { timeout: 3_000 });
    await frames(3);
    expect(highlighted().filter((id) => id !== 21 && id !== 31)).toEqual([]);
  });
});

describe("the pinned bar of a thread, as on Telegram", () => {
  const bar = () => page.getByTestId("pinned-bar");
  const barButton = () => bar().getByRole("button", { name: /^Tin nhắn đã ghim/ });
  const segments = () => document.querySelector<HTMLElement>("[data-testid=pin-segments]")!;
  /** Scrolls until the middle of the message's row is at the bottom of the view: it is the message at the bottom. */
  const bottomAt = async (scroller: HTMLElement, id: number) => {
    const rect = row(id).getBoundingClientRect();
    const viewBottom = scroller.getBoundingClientRect().top + scroller.clientTop + scroller.clientHeight;
    scroller.scrollTop += (rect.top + rect.bottom) / 2 - viewBottom;
    await frames(3);
  };
  const lit = (id: number) => vi.waitUntil(() => row(id).classList.contains("message-highlight"), { timeout: 3_000 });

  test("shows the pin nearest above the message at the bottom of the view, numbered from the oldest but for the newest", async () => {
    const { scroller } = await openThread({ pinned: [40, 25, 10] });
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim: Nội dung 40.");
    expect(segments().dataset).toMatchObject({ count: "3", current: "2" });

    await bottomAt(scroller, 30);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim #2: Nội dung 25.");
    expect(segments().dataset.current).toBe("1");
    await bottomAt(scroller, 25);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim #2: Nội dung 25.");
    await bottomAt(scroller, 12);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim #1: Nội dung 10.");
    expect(segments().dataset.current).toBe("0");
    // Above the oldest pin: still the oldest.
    await bottomAt(scroller, 5);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim #1: Nội dung 10.");

    // The list of pins opens beside the thread.
    await bar().getByRole("button", { name: "Xem 3 tin đã ghim" }).click();
    await expect.element(page.getByRole("heading", { name: "Tin nhắn đã ghim" })).toBeVisible();
  });

  test("a press goes to the pin shown and moves on to the next older one, around to the newest, which scrolling up does not undo", async () => {
    const { scroller } = await openThread({ pinned: [40, 25, 10] });
    await barButton().click();
    await lit(40);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim #2: Nội dung 25.");
    await barButton().click();
    await lit(25);
    expect(Math.abs(offsetFromCentre(scroller, row(25)))).toBeLessThan(scroller.clientHeight / 4);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim #1: Nội dung 10.");
    await barButton().click();
    await lit(10);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim: Nội dung 40.");

    // Going round: what is in view (around the oldest pin) does not take the bar back from the newest…
    scroller.scrollTop -= 40;
    await frames(4);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim: Nội dung 40.");
    // …until the reader scrolls down themselves: then it follows the view again.
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
    scroller.scrollTop += 1;
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim #1: Nội dung 10.");
  });

  test("whoever may pin unpins the message shown, after a question", async () => {
    const { unpinned } = await openThread({ pinned: [40, 25, 10] });
    expect(bar().getByRole("button", { name: "Ẩn thanh ghim" }).query()).toBeNull();
    await bar().getByRole("button", { name: "Bỏ ghim" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("Bạn muốn bỏ ghim tin nhắn này?");
    expect(unpinned).toEqual([]);
    await dialog.getByRole("button", { name: "Bỏ ghim" }).click();
    await vi.waitUntil(() => unpinned.length > 0);
    expect(unpinned).toEqual([40]);
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim: Nội dung 25.");
    await expect.element(dialog).not.toBeInTheDocument();
  });

  test("whoever may not pin hides the bar, which comes back when the pins change", async () => {
    const { store, pinned } = await openThread({
      pinned: [40, 25],
      group: { myRole: "Member", members: [member(2, "Trần Văn Hùng")], memberPermissions: { ...ALL_ALLOWED, pinMessages: false } },
    });
    await expect.element(barButton()).toBeVisible();
    expect(bar().getByRole("button", { name: "Bỏ ghim" }).query()).toBeNull();
    await bar().getByRole("button", { name: "Ẩn thanh ghim" }).click();
    await expect.element(bar()).not.toBeInTheDocument();
    expect(localStorage.getItem(`portal.pinnedBarHidden.${ME}.7`)).not.toBeNull();

    // Someone pins another message: the bar is back, on it.
    pinned.unshift(44);
    store.dispatch(portalApi.util.invalidateTags(["Conversations"]));
    await expect.element(barButton()).toHaveAccessibleName("Tin nhắn đã ghim: Nội dung 44.");
    expect(localStorage.getItem(`portal.pinnedBarHidden.${ME}.7`)).toBeNull();
  });
});

describe("selecting messages in a thread, as on Telegram", () => {
  const box = (id: number) => row(id).querySelector<HTMLInputElement>("[data-select-box] input");
  const bar = () => page.getByTestId("selection-bar");
  const composer = () => page.getByRole("textbox", { name: "Nhập tin nhắn…" });
  const select = async (text: string) => {
    await page.getByText(text).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Chọn", exact: true }).click();
  };

  test("starts from a message's menu with it selected, the bar in the box's place; a click toggles; none left ends it", async () => {
    await openThread();
    await select("Nội dung 43.");
    await expect.element(bar().getByRole("status")).toHaveTextContent("Đã chọn 1 tin nhắn");
    expect(box(43)!.checked).toBe(true);
    expect(box(41)!.checked).toBe(false);
    // Its checkbox has the focus; the box to write in is only hidden.
    await vi.waitUntil(() => document.activeElement === box(43));
    expect(composer().query()).toBeNull();

    await page.getByText("Nội dung 41.").click({ force: true });
    await expect.element(bar().getByRole("status")).toHaveTextContent("Đã chọn 2 tin nhắn");
    await expect.element(page.getByTestId("message-menu")).not.toBeInTheDocument();

    await page.getByText("Nội dung 41.").click({ force: true });
    await page.getByText("Nội dung 43.").click({ force: true });
    await expect.element(bar()).not.toBeInTheDocument();
    expect(box(43)).toBeNull();
    await expect.element(composer()).toBeVisible();
    await vi.waitUntil(() => document.activeElement === composer().element());
  });

  test("Shift+click selects the range from the last one toggled; Esc ends it", async () => {
    await openThread();
    await select("Nội dung 43.");
    await page.getByText("Nội dung 39.").click({ force: true, modifiers: ["Shift"] });
    await expect.element(bar().getByRole("status")).toHaveTextContent("Đã chọn 5 tin nhắn");
    expect([43, 42, 41, 40, 39].every((id) => box(id)!.checked)).toBe(true);
    expect(box(38)!.checked).toBe(false);

    await userEvent.keyboard("{Escape}");
    await expect.element(bar()).not.toBeInTheDocument();
    await expect.element(composer()).toBeVisible();
  });

  test("Esc in the dialog asking to delete closes the dialog only", async () => {
    await openThread();
    await select("Nội dung 43.");
    await bar().getByRole("button", { name: "Xoá" }).click();
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await expect.element(bar()).toBeVisible();
  });

  test("forwards the selected in one request, the oldest first, and ends", async () => {
    const { forwards } = await openThread();
    await select("Nội dung 43.");
    await page.getByText("Nội dung 41.").click({ force: true });
    await page.getByTestId("forward-selected").click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("heading", { name: "Chuyển tiếp 2 tin nhắn" })).toBeVisible();
    await dialog.getByText("Phòng Kế toán").click();
    await dialog.getByRole("button", { name: "Gửi tới 1 nơi" }).click();
    await vi.waitUntil(() => forwards.length > 0);
    expect(forwards).toEqual([{ messageIds: [41, 43], conversationIds: [9], userIds: [] }]);
    await expect.element(bar()).not.toBeInTheDocument();
  });

  test("deletes them in one request: the reader's own recalled for everyone, the other's removed on their side", async () => {
    const { deletes } = await openThread({ deleteResult: () => ({ recalled: [44], hidden: [43], refused: [] }) });
    await select("Nội dung 44.");
    await page.getByText("Nội dung 43.").click({ force: true });
    await bar().getByRole("button", { name: "Xoá" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("1/2 tin có thể thu hồi với mọi người; phần còn lại chỉ xoá phía bạn.");
    // Unticked unless the reader ticks it, as Telegram's.
    const recall = dialog.getByRole("checkbox", { name: "Thu hồi 1 tin với mọi người" });
    await expect.element(recall).not.toBeChecked();
    await dialog.getByText("Thu hồi 1 tin với mọi người").click();
    await expect.element(recall).toBeChecked();
    await dialog.getByRole("button", { name: "Xoá" }).click();
    await vi.waitUntil(() => deletes.length > 0);
    expect(deletes).toEqual([{ messageIds: [43, 44], forEveryone: true }]);
    await expect.element(bar()).not.toBeInTheDocument();
    await vi.waitUntil(() => document.getElementById("message-43") === null);
    await expect.element(page.getByText("Tin nhắn đã bị thu hồi")).toBeVisible();
    expect(row(44).textContent).not.toContain("Nội dung 44.");
  });

  test("offers only removing on the reader's side when none of them can be recalled", async () => {
    const { deletes } = await openThread();
    await select("Nội dung 43.");
    await page.getByText("Nội dung 41.").click({ force: true });
    await bar().getByRole("button", { name: "Xoá" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Xoá phía bạn" }).click();
    await vi.waitUntil(() => deletes.length > 0);
    expect(deletes).toEqual([{ messageIds: [41, 43], forEveryone: false }]);
    await vi.waitUntil(() => document.getElementById("message-41") === null && document.getElementById("message-43") === null);
  });

  /** The mouse pressed on a message (its row's empty room, unless `on` says where), then moved and let go. */
  const mouse = () => {
    let at = { clientX: 0, clientY: 0 };
    const centre = (id: number) => {
      const rect = row(id).getBoundingClientRect();
      return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    };
    return {
      press: (id: number, on: Element = row(id)) => {
        at = centre(id);
        on.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1, ...at }));
      },
      moveTo: async (where: number | { clientX: number; clientY: number }) => {
        at = typeof where === "number" ? centre(where) : where;
        document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 1, ...at }));
        await frames(1);
      },
      release: () => document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, ...at })),
    };
  };
  const cover = (id: number) => row(id).querySelector<HTMLElement>("[data-testid=select-row]")!;
  const count = () => bar().getByRole("status");

  test("a drag from a message's empty room onto others starts selecting every one it passes, live; its click does nothing", async () => {
    await openThread();
    const drag = mouse();
    drag.press(43);
    // Within the message it began on, nothing yet.
    await drag.moveTo(43);
    expect(bar().query()).toBeNull();
    await drag.moveTo(42);
    await expect.element(count()).toHaveTextContent("Đã chọn 2 tin nhắn");
    await drag.moveTo(40);
    await expect.element(count()).toHaveTextContent("Đã chọn 4 tin nhắn");
    drag.release();
    expect([43, 42, 41, 40].every((id) => box(id)!.checked)).toBe(true);
    expect(box(39)!.checked).toBe(false);
    expect(document.body.style.userSelect).toBe("");
    // The click that ends the drag, where it was let go, toggles nothing.
    cover(40).click();
    await frames();
    await expect.element(count()).toHaveTextContent("Đã chọn 4 tin nhắn");
    // The next one does.
    cover(40).click();
    await expect.element(count()).toHaveTextContent("Đã chọn 3 tin nhắn");
  });

  test("a drag from a message's text selects text, not messages", async () => {
    await openThread();
    const drag = mouse();
    drag.press(43, page.getByText("Nội dung 43.").element());
    await drag.moveTo(41);
    drag.release();
    await frames();
    expect(bar().query()).toBeNull();
  });

  test("while selecting, a drag that began on a selected message deselects what it passes, and selects otherwise", async () => {
    await openThread();
    await select("Nội dung 44.");
    await page.getByText("Nội dung 40.").click({ force: true, modifiers: ["Shift"] });
    await expect.element(count()).toHaveTextContent("Đã chọn 5 tin nhắn");

    const off = mouse();
    off.press(43);
    await off.moveTo(42);
    off.release();
    await expect.element(count()).toHaveTextContent("Đã chọn 3 tin nhắn");
    expect([44, 41, 40].every((id) => box(id)!.checked)).toBe(true);
    expect(box(43)!.checked || box(42)!.checked).toBe(false);

    await frames();
    const on = mouse();
    on.press(43);
    await on.moveTo(41);
    await on.moveTo(39);
    on.release();
    // 43 and 42 again, 41 and 40 already, and 39.
    await expect.element(count()).toHaveTextContent("Đã chọn 6 tin nhắn");
  });

  test("a drag near the thread's top edge scrolls it on, selecting what comes into view", async () => {
    const { scroller } = await openThread();
    const drag = mouse();
    drag.press(43);
    await drag.moveTo(42);
    await expect.element(count()).toHaveTextContent("Đã chọn 2 tin nhắn");
    const before = scroller.scrollTop;
    const top = scroller.getBoundingClientRect();
    await drag.moveTo({ clientX: top.left + top.width / 2, clientY: top.top - 10 });
    await frames(20);
    drag.release();
    expect(scroller.scrollTop).toBeLessThan(before);
    const selected = Number(/\d+/.exec(count().element().textContent ?? "")![0]);
    expect(selected).toBeGreaterThan(5);
  });

  test("a long touch on a message starts selecting with it; a tap then toggles; a touch that moves selects nothing", async () => {
    await openThread();
    const text = page.getByText("Nội dung 43.").element();
    const touch = (target: Element, type: string, y = 0) =>
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", isPrimary: true, clientX: 0, clientY: y }));

    touch(text, "pointerdown");
    touch(text, "pointermove", 40);
    await new Promise((resolve) => setTimeout(resolve, 700));
    touch(text, "pointerup", 40);
    expect(bar().query()).toBeNull();

    touch(text, "pointerdown");
    await expect.element(count()).toHaveTextContent("Đã chọn 1 tin nhắn");
    touch(text, "pointerup");
    // The click that ends the touch lands on the row's cover now, and toggles nothing.
    cover(43).click();
    await frames();
    await expect.element(count()).toHaveTextContent("Đã chọn 1 tin nhắn");
    cover(41).click();
    await expect.element(count()).toHaveTextContent("Đã chọn 2 tin nhắn");
  });

  test("Ctrl+C copies the selected texts and Delete asks to delete them", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await openThread();
    await select("Nội dung 43.");
    await page.getByText("Nội dung 41.").click({ force: true });
    await userEvent.keyboard("{Control>}c{/Control}");
    expect(write).toHaveBeenCalledWith("Nội dung 41.\n\nNội dung 43.");
    await userEvent.keyboard("{Delete}");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
  });
});

describe("presence in the header", () => {
  const inAMinute = () => new Date(Date.now() + 60_000).toISOString();
  const aMinuteAgo = () => new Date(Date.now() - 60_000).toISOString();

  test("a group counts as active only those whose lease runs, and the reader", async () => {
    await openThread({
      group: {
        members: [
          { ...member(2, "Trần Văn Hùng"), lastActiveAt: aMinuteAgo(), onlineUntil: inAMinute() },
          // Active a moment ago, but their lease has run out: not counted (the old "within two minutes" rule would).
          { ...member(3, "Lê Thị Mai"), lastActiveAt: aMinuteAgo(), onlineUntil: aMinuteAgo() },
          // Hidden by privacy: never counted.
          { ...member(4, "Phạm Minh Đức"), lastSeenApprox: "Recently" },
        ],
      },
    });
    await expect.element(page.getByText("4 thành viên · 2 đang hoạt động", { exact: true })).toBeVisible();
  });

  test("a direct conversation shows the approximate status when the partner's is hidden", async () => {
    // A direct conversation still (the options' group only lends its details).
    await openThread({ group: { isGroup: false, name: null, members: [{ ...member(2, "Trần Văn Hùng"), lastSeenApprox: "WithinWeek" }] } });
    await expect.element(page.getByText("Hoạt động trong tuần qua", { exact: true })).toBeVisible();
  });

  test("a direct conversation reads \"active now\" while the partner's lease runs", async () => {
    await openThread({ group: { isGroup: false, name: null, members: [{ ...member(2, "Trần Văn Hùng"), lastActiveAt: aMinuteAgo(), onlineUntil: inAMinute() }] } });
    await expect.element(page.getByText("Đang hoạt động", { exact: true })).toBeVisible();
  });
});
