import { Provider } from "react-redux";
import { afterEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import type {
  ChatAttachmentDto,
  ChatMessageDto,
  ConversationDto,
  ConversationMemberDto,
  GroupMemberPermissionsDto,
} from "@/shared/api/generated/portalApi";
import { ALL_ALLOWED } from "../lib/groupRoles";
import { ForwardDialog } from "./ForwardDialog";

afterEach(() => vi.restoreAllMocks());

const ME = 1;
const member = (userId: number, fullName: string) =>
  ({ userId, fullName, avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null }) as ConversationMemberDto;

const conversation = (id: number, name: string | null, over: Partial<ConversationDto> = {}): ConversationDto => ({
  id,
  isGroup: name !== null,
  name,
  members: [member(2, "Trần Văn Hùng"), member(3, "Lê Thị Lan")],
  lastMessage: null,
  unreadCount: 0,
  unreadReactionCount: 0,
  unreadReactionMessageIds: [],
  unreadMentionCount: 0,
  unreadMentionMessageIds: [],
  newMembersSeeHistory: true,
  lastReadMessageId: 0,
  lastMessageAt: null,
  isMuted: false,
  myRole: "Member",
  photoUrl: null,
  memberPermissions: ALL_ALLOWED,
  dissolvedAt: null,
  autoDeleteSeconds: 0,
  ...over,
});
const limited = (over: Partial<GroupMemberPermissionsDto>) => ({ ...ALL_ALLOWED, ...over });

/** A direct conversation, and groups that each let their members send less. */
const conversations = [
  conversation(1, null, { members: [member(2, "Trần Văn Hùng")] }),
  conversation(2, "Nhóm mở"),
  conversation(3, "Nhóm không chữ", { memberPermissions: limited({ sendMessages: false }) }),
  conversation(4, "Nhóm không liên kết", { memberPermissions: limited({ sendLinks: false }) }),
  conversation(5, "Nhóm không ảnh", { memberPermissions: limited({ sendPhotos: false }) }),
  conversation(6, "Nhóm phó nhóm", { myRole: "Deputy", memberPermissions: limited({ sendMessages: false, sendPhotos: false }) }),
  conversation(7, "Nhóm đã giải tán", { myRole: "Leader", dissolvedAt: "2026-11-24T08:00:00Z" }),
];

const image: ChatAttachmentDto = { id: "a9", kind: "Image", fileName: "anh.png", contentType: "image/png", size: 3, width: 10, height: 10, preview: null };
const message = (content: string, attachments: ChatAttachmentDto[] = []): ChatMessageDto => ({
  id: 50,
  conversationId: 2,
  kind: "Text",
  senderId: 2,
  content,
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
  attachments,
  reactions: [],
  systemEvent: null,
  eventNames: [],
  mentions: [],
  clientMessageId: null,
  poll: null,
});

async function offered(shown: ChatMessageDto) {
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname.endsWith("/api/Conversations")) return Response.json({ items: conversations, nextCursor: null });
    return Response.json({ items: [], nextCursor: null });
  });
  await render(
    <Provider store={makeStore()}>
      <ForwardDialog message={shown} myId={ME} onClose={() => {}} />
    </Provider>,
  );
  const recent = page.getByRole("dialog").getByRole("list").first();
  await expect.element(recent.getByText("Nhóm mở")).toBeVisible();
  return [...recent.element().querySelectorAll("li .truncate")].map((name) => name.textContent);
}

test("a text is offered only where the reader may send text", async () => {
  expect(await offered(message("Họp lúc 3 giờ"))).toEqual(["Trần Văn Hùng", "Nhóm mở", "Nhóm không liên kết", "Nhóm không ảnh", "Nhóm phó nhóm"]);
});

test("a text with a web address is not offered where links are off", async () => {
  expect(await offered(message("Xem https://a.example"))).toEqual(["Trần Văn Hùng", "Nhóm mở", "Nhóm không ảnh", "Nhóm phó nhóm"]);
});

test("an image alone is offered where images may be sent, text or not", async () => {
  expect(await offered(message("", [image]))).toEqual(["Trần Văn Hùng", "Nhóm mở", "Nhóm không chữ", "Nhóm không liên kết", "Nhóm phó nhóm"]);
});

test("several selected are offered only where every one may be sent, and go in one request, the oldest first", async () => {
  const forwarded: unknown[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const request = input as Request;
    const url = new URL(request.url, location.href);
    if (request.method === "POST" && url.pathname.endsWith("/api/Conversations/2/messages/forward")) {
      forwarded.push(await request.json());
      return Response.json([2]);
    }
    if (url.pathname.endsWith("/api/Conversations")) return Response.json({ items: conversations, nextCursor: null });
    return Response.json({ items: [], nextCursor: null });
  });
  const onClose = vi.fn();
  const onForwarded = vi.fn();
  const text = message("Họp lúc 3 giờ");
  const picture = { ...message("", [image]), id: 49 };
  await render(
    <Provider store={makeStore()}>
      <ForwardDialog messages={[text, picture]} myId={ME} onClose={onClose} onForwarded={onForwarded} />
    </Provider>,
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Chuyển tiếp 2 tin nhắn" })).toBeVisible();
  await expect.element(page.getByTestId("forward-preview")).toHaveTextContent("2 tin nhắn");
  const recent = dialog.getByRole("list").first();
  await expect.element(recent.getByText("Nhóm mở")).toBeVisible();
  expect([...recent.element().querySelectorAll("li .truncate")].map((name) => name.textContent))
    .toEqual(["Trần Văn Hùng", "Nhóm mở", "Nhóm không liên kết", "Nhóm phó nhóm"]);

  await recent.getByText("Nhóm mở").click();
  await dialog.getByRole("button", { name: "Gửi tới 1 nơi" }).click();
  await vi.waitUntil(() => onForwarded.mock.calls.length > 0);
  expect(forwarded).toEqual([{ messageIds: [49, 50], conversationIds: [2], userIds: [] }]);
  expect(onClose).toHaveBeenCalled();
});
