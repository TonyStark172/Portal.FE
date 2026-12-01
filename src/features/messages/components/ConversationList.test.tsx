import { Provider } from "react-redux";
import { afterEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import { portalApi, type ConversationDto, type ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { emitHubSignal } from "@/shared/realtime/hub";
import { ALL_ALLOWED } from "../lib/groupRoles";
import { ConversationList } from "./ConversationList";

afterEach(() => vi.restoreAllMocks());

const ME = 1;
const member = (userId: number, fullName: string) => ({ userId, fullName, avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null }) as ConversationMemberDto;
const conversation = (id: number, isGroup: boolean, members: ConversationMemberDto[], content: string): ConversationDto => ({
  id,
  isGroup,
  name: isGroup ? "Nhóm dự án" : null,
  members,
  lastMessage: { id: id * 10, kind: "Text", senderId: members[0].userId, content, isRecalled: false, attachmentKinds: [], systemEvent: null, eventNames: [], sentAt: "2026-11-28T08:00:00Z" },
  unreadCount: 0,
  lastReadMessageId: id * 10,
  lastMessageAt: null,
  unreadReactionCount: 0,
  unreadReactionMessageIds: [],
  unreadMentionCount: 0,
  unreadMentionMessageIds: [],
  isMuted: false,
  myRole: "Member",
  photoUrl: null,
  memberPermissions: ALL_ALLOWED,
  newMembersSeeHistory: true,
  dissolvedAt: null,
  autoDeleteSeconds: 0,
});

const direct = conversation(4, false, [member(2, "Trần Văn Hùng")], "Chào anh");
const group = conversation(5, true, [member(2, "Trần Văn Hùng"), member(3, "Lê Thị Lan"), member(ME, "Nguyễn An")], "Họp lúc 9 giờ");

/** Shows the list as the server has it; returns a way to change what the server has and have the list read again. */
async function showList(items = [direct, group]) {
  let current = items;
  vi.spyOn(window, "fetch").mockImplementation(async () => Response.json({ items: current, nextCursor: null }));
  const store = makeStore();
  await render(
    <Provider store={store}>
      <ConversationList selectedId={null} onSelect={() => {}} onNew={() => {}} myId={ME} />
    </Provider>,
  );
  await expect.element(page.getByText("Chào anh")).toBeVisible();
  return (next: ConversationDto[]) => {
    current = next;
    store.dispatch(portalApi.util.invalidateTags(["Conversations"]));
  };
}

const typing = (conversationId: number, userId: number) => emitHubSignal({ kind: "Typing", broadcast: false, conversationId, userId });
const row = (name: string) => page.getByRole("button", { name: new RegExp(name) });

test("a conversation's row says someone is typing there instead of the latest message, until they stop", async () => {
  await showList();

  typing(4, 2);
  await expect.element(row("Trần Văn Hùng")).toHaveTextContent("đang nhập…");
  await expect.element(page.getByText("Chào anh")).not.toBeInTheDocument();
  await expect.element(page.getByText("Hùng: Họp lúc 9 giờ")).toBeVisible();

  emitHubSignal({ kind: "TypingStopped", broadcast: false, conversationId: 4, userId: 2 });
  await expect.element(page.getByText("Chào anh")).toBeVisible();
});

test("a group's row says who is typing, by given name, or how many", async () => {
  await showList();

  typing(5, 3);
  await expect.element(page.getByText("Lan đang nhập…")).toBeVisible();

  typing(5, 2);
  await expect.element(page.getByText("2 người đang nhập…")).toBeVisible();
});

const rowItem = (name: string) => row(name).element().closest("li")!;

test("a conversation that moves to the top slides there from where it was", async () => {
  const serverHas = await showList();
  const groupWasAt = rowItem("Nhóm dự án").getBoundingClientRect().top;
  const directWasAt = rowItem("Trần Văn Hùng").getBoundingClientRect().top;
  // Recorded as they start, since a slide is over before a slow run could look at it.
  const animate = vi.spyOn(Element.prototype, "animate");

  serverHas([{ ...group, lastMessage: { ...group.lastMessage!, id: 51, content: "Lùi sang 10 giờ" } }, direct]);
  await expect.element(page.getByText("Lùi sang 10 giờ")).toBeVisible();

  const slide = animate.mock.contexts.indexOf(rowItem("Nhóm dự án"));
  expect(slide).not.toBe(-1);
  const [from] = animate.mock.calls[slide][0] as Keyframe[];
  expect(from.transform).toBe(`translateY(${groupWasAt - directWasAt}px)`);
});

test("a conversation that moves to the top keeps the focus when its row has it", async () => {
  const serverHas = await showList();
  const button = row("Nhóm dự án").element() as HTMLButtonElement;
  button.focus();

  serverHas([{ ...group, lastMessage: { ...group.lastMessage!, id: 51, content: "Lùi sang 10 giờ" } }, direct]);
  await expect.element(page.getByText("Lùi sang 10 giờ")).toBeVisible();

  expect(document.activeElement).toBe(button);
});

test("a row shows a heart while others' reactions to the reader's messages there are new to them, and still the latest message", async () => {
  const serverHas = await showList([{ ...direct, unreadReactionCount: 2, unreadReactionMessageIds: [38, 39] }, group]);
  await expect.element(row("Trần Văn Hùng")).toHaveTextContent("Chào anh");
  await expect.element(row("Trần Văn Hùng").getByRole("img", { name: "Cảm xúc mới" })).toBeVisible();
  expect(row("Nhóm dự án").getByRole("img", { name: "Cảm xúc mới" }).query()).toBeNull();

  serverHas([direct, group]);
  await expect.element(row("Trần Văn Hùng").getByRole("img", { name: "Cảm xúc mới" })).not.toBeInTheDocument();
});

test("a row shows an @ before its count while messages there that mention the reader are not seen yet, in the accent even when muted", async () => {
  const serverHas = await showList([
    { ...direct, unreadCount: 3, unreadMentionCount: 1, unreadMentionMessageIds: [38] },
    { ...group, unreadCount: 5, isMuted: true, unreadMentionCount: 2, unreadMentionMessageIds: [48, 49] },
  ]);
  const mention = (name: string) => row(name).getByRole("img", { name: "Lượt nhắc mới" });
  await expect.element(mention("Trần Văn Hùng")).toBeVisible();
  await expect.element(mention("Nhóm dự án")).toBeVisible();
  for (const name of ["Trần Văn Hùng", "Nhóm dự án"]) {
    const badge = mention(name).element();
    expect(badge.className).toContain("bg-accent");
    // Before the count.
    const count = badge.nextElementSibling as HTMLElement;
    expect(count.textContent).toMatch(/Chưa đọc: \d/);
  }
  // The muted conversation's count is grey; its @ is not.
  expect(mention("Nhóm dự án").element().nextElementSibling!.hasAttribute("data-muted")).toBe(true);

  serverHas([{ ...direct, unreadCount: 3 }, group]);
  await expect.element(mention("Trần Văn Hùng")).not.toBeInTheDocument();
  expect(mention("Nhóm dự án").query()).toBeNull();
});
