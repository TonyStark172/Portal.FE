import "@/app/globals.css";
import { createRef, type ReactNode, type Ref } from "react";
import { Provider } from "react-redux";
import { toast } from "@heroui/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { makeStore } from "@/core/store";
import type { ChatMentionDto, ChatMessageDto, ConversationMemberDto, EditChatMessageCommand, GroupMemberPermissionsDto, SendChatMessageCommand } from "@/shared/api/generated/portalApi";
import { readDraft, readDraftWithMentions, saveDraft } from "../lib/drafts";
import { ALL_ALLOWED, groupPermissions, type GroupPermissions } from "../lib/groupRoles";
import { resetOutbox } from "../lib/outbox";
import { MessageComposer, restrictionOf, type ComposerClosed, type MessageComposerHandle } from "./MessageComposer";

afterEach(() => {
  sessionStorage.clear();
  resetOutbox();
  vi.restoreAllMocks();
});

function message(id: number, content: string, mentions: ChatMentionDto[] = []): ChatMessageDto {
  return {
    id,
    conversationId: 1,
    kind: "Text",
    senderId: 1,
    content,
    sentAt: "2026-11-24T04:00:00Z",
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
    mentions,
    clientMessageId: null,
    poll: null,
  };
}

const store = makeStore();

/** What a member of a group may do where the leader changed only `over` from everything. */
const memberOf = (over: Partial<GroupMemberPermissionsDto>): GroupPermissions =>
  groupPermissions({ isGroup: true, myRole: "Member", memberPermissions: { ...ALL_ALLOWED, ...over }, dissolvedAt: null });
const NOTHING_TO_SEND = { sendMessages: false, sendPhotos: false, sendVideos: false, sendFiles: false, sendPolls: false };

function composer({ conversationId = 1, editing = null, closed = null, permissions, ref, onEditLast, onSent = () => {}, members = [], isGroup }: {
  conversationId?: number;
  members?: ConversationMemberDto[];
  isGroup?: boolean;
  editing?: ChatMessageDto | null;
  closed?: ComposerClosed | null;
  permissions?: GroupPermissions;
  ref?: Ref<MessageComposerHandle>;
  onEditLast?: () => boolean;
  onSent?: (message: ChatMessageDto) => void;
} = {}): ReactNode {
  return (
    <Provider store={store}>
      <MessageComposer
        key={conversationId}
        ref={ref}
        permissions={permissions}
        conversationId={conversationId}
        members={members}
        isGroup={isGroup}
        myId={7}
        canWrite
        closed={closed}
        replyTo={null}
        editing={editing}
        onCancelReply={() => {}}
        onCancelEdit={() => {}}
        onSent={onSent}
        onEditLast={onEditLast}
        focusKey={editing?.id}
      />
    </Provider>
  );
}

const box = () => page.getByRole("textbox", { name: "Nhập tin nhắn…" });
const SAVE_EDIT = "Lưu chỉnh sửa";

describe("the draft of a conversation", () => {
  test("is saved shortly after typing, and comes back when the conversation is opened again", async () => {
    const screen = await render(composer());
    await box().fill("Chào anh");
    await vi.waitUntil(() => readDraft(7, 1) === "Chào anh", { timeout: 2_000 });

    await screen.rerender(composer({ conversationId: 2 }));
    await expect.element(box()).toHaveValue("");
    await screen.rerender(composer({ conversationId: 1 }));
    await expect.element(box()).toHaveValue("Chào anh");
  });

  test("is saved at once when another conversation is opened before the wait is over", async () => {
    const screen = await render(composer());
    await box().fill("Vừa gõ xong");
    await screen.rerender(composer({ conversationId: 2 }));
    expect(readDraft(7, 1)).toBe("Vừa gõ xong");
  });

  test("is not overwritten by a message being edited, and comes back when the edit ends", async () => {
    const screen = await render(composer());
    await box().fill("Chưa gửi");
    await screen.rerender(composer({ editing: message(3, "Tin cũ") }));
    await expect.element(box()).toHaveValue("Tin cũ");
    await box().fill("Tin cũ đã sửa");
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(readDraft(7, 1)).toBe("Chưa gửi");

    await screen.rerender(composer());
    await expect.element(box()).toHaveValue("Chưa gửi");
  });

  test("is cleared as soon as the message is sent, whatever the server answers", async () => {
    vi.spyOn(window, "fetch").mockImplementation(async () => new Response(null, { status: 500 }));
    saveDraft(7, 1, "Gửi đi");
    const onSent = vi.fn();
    await render(composer({ onSent }));
    await expect.element(box()).toHaveValue("Gửi đi");

    await userEvent.type(box(), "{Enter}");
    await expect.element(box()).toHaveValue("");
    expect(readDraft(7, 1)).toBe("");
    // Refused, it is marked in the thread (see outbox), not given back to the box.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect.element(box()).toHaveValue("");
  });
});

describe("sending from the box", () => {
  test("frees it at once for the next message, and the messages go out one after the other, in order", async () => {
    const answers: ((response: Response) => void)[] = [];
    const bodies: SendChatMessageCommand[] = [];
    vi.spyOn(window, "fetch").mockImplementation(async (input) => {
      if (input instanceof Request && input.method === "POST" && input.url.endsWith("/api/Conversations/1/messages")) {
        bodies.push(await input.json());
        return new Promise<Response>((resolve) => answers.push(resolve));
      }
      return new Response(null, { status: 404 });
    });
    const onSent = vi.fn();
    await render(composer({ onSent }));

    await box().fill("Một");
    await userEvent.type(box(), "{Enter}");
    await expect.element(box()).toHaveValue("");
    await box().fill("Hai");
    await userEvent.type(box(), "{Enter}");
    await expect.element(box()).toHaveValue("");

    // Each is shown at once, unconfirmed (a temporary id), with the id it is sent with.
    const shown = onSent.mock.calls.map(([sent]) => sent as ChatMessageDto);
    expect(shown.map((sent) => sent.content)).toEqual(["Một", "Hai"]);
    expect(shown.every((sent) => sent.id < 0 && sent.clientMessageId)).toBe(true);

    // The second waits for the first to be answered.
    await vi.waitUntil(() => bodies.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(bodies.map((body) => body.content)).toEqual(["Một"]);
    answers[0](Response.json({ ...message(10, "Một"), clientMessageId: shown[0].clientMessageId }));
    await vi.waitUntil(() => bodies.length === 2);
    expect(bodies.map((body) => body.clientMessageId)).toEqual(shown.map((sent) => sent.clientMessageId));
    answers[1](Response.json({ ...message(11, "Hai"), clientMessageId: shown[1].clientMessageId }));
  });
});

describe("the up arrow in the box", () => {
  test("edits the last message when nothing is written", async () => {
    const onEditLast = vi.fn(() => true);
    await render(composer({ onEditLast }));
    await box().click();
    await userEvent.keyboard("{ArrowUp}");
    expect(onEditLast).toHaveBeenCalledTimes(1);
  });

  test("moves in the text as usual once something is written, or with a modifier key", async () => {
    const onEditLast = vi.fn(() => true);
    await render(composer({ onEditLast }));
    await box().click();
    await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
    await box().fill("Dòng một");
    await userEvent.keyboard("{ArrowUp}");
    expect(onEditLast).not.toHaveBeenCalled();
  });
});

describe("where the reader may not send", () => {
  test("a member of a group who may send nothing sees why, with no box, files or poll", async () => {
    await render(composer({ permissions: memberOf(NOTHING_TO_SEND) }));
    await expect.element(page.getByRole("status")).toHaveTextContent("Trưởng nhóm đã tắt quyền gửi tin nhắn của thành viên");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelector("input[type=file]")).toBeNull();
    expect(page.getByRole("button", { name: "Tạo cuộc bình chọn" }).elements()).toHaveLength(0);
  });

  test("they can still edit their own message there", async () => {
    await render(composer({ permissions: memberOf(NOTHING_TO_SEND), editing: message(3, "Tin cũ") }));
    await expect.element(box()).toHaveValue("Tin cũ");
    await expect.element(box()).toBeEnabled();
  });

  test("a deputy is never limited by what members may do", async () => {
    const deputy = groupPermissions({
      isGroup: true, myRole: "Deputy", memberPermissions: { ...ALL_ALLOWED, ...NOTHING_TO_SEND, sendLinks: false }, dissolvedAt: null,
    });
    await render(composer({ permissions: deputy }));
    await expect.element(box()).toBeEnabled();
    await box().fill("Xem https://example.com");
    await expect.element(page.getByRole("button", { name: "Gửi", exact: true })).toBeEnabled();
    expect(document.querySelector("[data-testid=composer-hint]")).toBeNull();
  });

  test("a dissolved group says it is history only, even for an edit", async () => {
    await render(composer({ closed: "dissolved", editing: message(3, "Tin cũ") }));
    await expect.element(page.getByRole("status")).toHaveTextContent("Nhóm đã giải tán. Bạn chỉ xem lại được tin nhắn cũ.");
    expect(document.querySelector("textarea")).toBeNull();
  });
});

describe("what a group's member may send", () => {
  const attach = () => page.getByRole("button", { name: "Đính kèm ảnh, video hoặc tệp" });
  const poll = () => page.getByRole("button", { name: "Tạo cuộc bình chọn" });
  const accept = () => document.querySelector<HTMLInputElement>("input[type=file]")?.accept;

  test("without text, the field is closed and says why, but files and polls can still be sent", async () => {
    saveDraft(7, 1, "Nháp cũ");
    await render(composer({ permissions: memberOf({ sendMessages: false }) }));
    await expect.element(box()).toBeDisabled();
    await expect.element(box()).toHaveValue("");
    await expect.element(box()).toHaveAttribute("placeholder", "Thành viên không được gửi tin nhắn văn bản trong nhóm này");
    await expect.element(attach()).toBeVisible();
    await expect.element(poll()).toBeVisible();
    // 👍 is a text too: the send button stands there, with nothing to send yet.
    expect(page.getByRole("button", { name: "Gửi 👍" }).query()).toBeNull();
    await expect.element(page.getByRole("button", { name: "Gửi", exact: true })).toBeDisabled();
    // The draft is kept for when text is allowed again.
    expect(readDraft(7, 1)).toBe("Nháp cũ");
  });

  test("the attach button picks only the kinds allowed, and is gone when none is", async () => {
    const screen = await render(composer({ permissions: memberOf({ sendVideos: false, sendFiles: false }) }));
    expect(accept()).toBe("image/jpeg,image/png,image/webp,image/gif");
    await screen.rerender(composer({ permissions: memberOf({ sendPhotos: false }) }));
    expect(accept()!.split(",")).toEqual([
      "video/mp4", "video/webm", "video/quicktime", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".csv", ".zip",
    ]);
    await screen.rerender(composer({ permissions: memberOf({ sendPhotos: false, sendVideos: false, sendFiles: false }) }));
    await expect.element(box()).toBeEnabled();
    expect(attach().query()).toBeNull();
    expect(accept()).toBeUndefined();
    await expect.element(poll()).toBeVisible();
  });

  test("the poll button is gone without polls", async () => {
    await render(composer({ permissions: memberOf({ sendPolls: false }) }));
    await expect.element(attach()).toBeVisible();
    expect(poll().query()).toBeNull();
  });

  test("a file of a kind not allowed, dropped or pasted, is refused with a word naming the kind", async () => {
    const danger = vi.spyOn(toast, "danger");
    vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
    const ref = createRef<MessageComposerHandle>();
    await render(composer({ ref, permissions: memberOf({ sendPhotos: false }) }));
    ref.current!.addFiles([
      new File(["png"], "anh.png", { type: "image/png" }),
      new File(["png"], "anh2.png", { type: "image/png" }),
      new File(["pdf"], "bao-cao.pdf", { type: "application/pdf" }),
    ]);
    await expect.element(page.getByText("bao-cao.pdf")).toBeVisible();
    expect(page.getByRole("img", { name: "anh.png" }).query()).toBeNull();
    expect(danger).toHaveBeenCalledTimes(1);
    expect(danger).toHaveBeenCalledWith("Thành viên không được gửi ảnh trong nhóm này");
  });

  test("a web address holds the message up with a hint where links are off", async () => {
    vi.spyOn(window, "fetch").mockImplementation(async () => new Response(null, { status: 500 }));
    const onSent = vi.fn();
    await render(composer({ permissions: memberOf({ sendLinks: false }), onSent }));
    await box().fill("Xem https://example.com nhé");
    await expect.element(page.getByTestId("composer-hint")).toHaveTextContent("Thành viên không được gửi liên kết trong nhóm này");
    await expect.element(page.getByRole("button", { name: "Gửi", exact: true })).toBeDisabled();
    await userEvent.type(box(), "{Enter}");
    expect(onSent).not.toHaveBeenCalled();
    await expect.element(box()).toHaveValue("Xem https://example.com nhé");

    // Without it, the message goes.
    await box().fill("Xem trang chủ nhé");
    await expect.element(page.getByTestId("composer-hint")).not.toBeInTheDocument();
    await userEvent.type(box(), "{Enter}");
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  test("an edit may keep the web addresses its message had, but not add one", async () => {
    const original = message(3, "Tài liệu https://a.example/x");
    await render(composer({ permissions: memberOf({ sendLinks: false }), editing: original }));
    await box().fill("Tài liệu đã sửa https://a.example/x");
    expect(document.querySelector("[data-testid=composer-hint]")).toBeNull();
    await expect.element(page.getByRole("button", { name: SAVE_EDIT })).toBeEnabled();
    await box().fill("Tài liệu https://a.example/x và https://b.example");
    await expect.element(page.getByTestId("composer-hint")).toHaveTextContent("Thành viên không được gửi liên kết trong nhóm này");
    await expect.element(page.getByRole("button", { name: SAVE_EDIT })).toBeDisabled();
  });
});

test("what holds a message up is said as the server would refuse it", () => {
  expect(restrictionOf(memberOf({}), "Chào https://a.example", ["Image", "Video", "Attachment"])).toBeNull();
  expect(restrictionOf(memberOf({ sendMessages: false }), "Chào", [])).toBe("messages.restricted.text");
  expect(restrictionOf(memberOf({ sendMessages: false }), "  ", ["Image"])).toBeNull();
  expect(restrictionOf(memberOf({ sendLinks: false }), "http://a.example", [])).toBe("messages.restricted.links");
  expect(restrictionOf(memberOf({ sendVideos: false }), "", ["Image", "Video"])).toBe("messages.restricted.Video");
  expect(restrictionOf(memberOf({ sendFiles: false }), "", ["Attachment"])).toBe("messages.restricted.Attachment");
});

describe("mentions in the box", () => {
  const person = (userId: number, fullName: string, isActive = true): ConversationMemberDto => ({
    userId, fullName, avatarUrl: null, isActive, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null,
  });
  const MEMBERS = [person(2, "Lê Văn Hùng"), person(3, "Nguyễn Thị Hương"), person(4, "Trần Đức", false)];
  const leader = groupPermissions({ isGroup: true, myRole: "Leader", memberPermissions: ALL_ALLOWED, dissolvedAt: null });
  // Room above the box, where the list opens.
  const inGroup = (over: Parameters<typeof composer>[0] = {}) => (
    <div style={{ paddingTop: 320 }}>{composer({ isGroup: true, members: MEMBERS, permissions: memberOf({}), ...over })}</div>
  );
  const list = () => page.getByRole("listbox", { name: "Nhắc đến thành viên" });
  // The name of each (after the avatar).
  const options = () => [...document.querySelectorAll("[role=option]")].map((option) => option.lastElementChild?.textContent);
  const ALL = "@all — Thông báo cho cả nhóm";
  // A box left by the test before saves its draft as it goes away, after that test's own clean up.
  beforeEach(() => sessionStorage.clear());

  /** Answers the messages sent (with their bodies kept) and the edits saved. */
  function serve() {
    const sent: SendChatMessageCommand[] = [];
    const edited: EditChatMessageCommand[] = [];
    vi.spyOn(window, "fetch").mockImplementation(async (input) => {
      const request = input as Request;
      if (request.method === "POST" && request.url.endsWith("/api/Conversations/1/messages")) {
        const body = (await request.json()) as SendChatMessageCommand;
        sent.push(body);
        return Response.json({ ...message(10, body.content), clientMessageId: body.clientMessageId });
      }
      if (request.method === "PUT" && request.url.endsWith("/api/Conversations/messages/3")) {
        edited.push((await request.json()) as EditChatMessageCommand);
        return Response.json(message(3, ""));
      }
      return new Response(null, { status: 404 });
    });
    return { sent, edited };
  }

  test("@ at the start of a word in a group lists its members (not the reader, not closed accounts)", async () => {
    await render(inGroup());
    await userEvent.type(box(), "Chào @");
    await expect.element(list()).toBeVisible();
    expect(options()).toEqual(["Lê Văn Hùng", "Nguyễn Thị Hương"]);
    await expect.element(box()).toHaveAttribute("aria-controls", list().element().id);
    await expect.element(box()).toHaveAttribute("aria-activedescendant", document.querySelector("[role=option]")!.id);

    // Not in the middle of a word.
    await box().fill("mail@");
    await userEvent.type(box(), "c");
    expect(list().query()).toBeNull();
  });

  test("no list in a direct conversation", async () => {
    await render(composer({ members: MEMBERS }));
    await userEvent.type(box(), "@");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(list().query()).toBeNull();
  });

  test("filters by what is typed after @, whatever its accents", async () => {
    await render(inGroup());
    await userEvent.type(box(), "@huong");
    await expect.element(list()).toBeVisible();
    expect(options()).toEqual(["Nguyễn Thị Hương"]);
    // Nobody matching: no list.
    await userEvent.type(box(), "zz");
    await expect.element(list()).not.toBeInTheDocument();
  });

  test("picks with the keyboard and sends the mention with the message", async () => {
    const { sent } = serve();
    await render(inGroup());
    await userEvent.type(box(), "Nhờ @h");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("option", { name: "Nguyễn Thị Hương" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Enter}");
    await expect.element(box()).toHaveValue("Nhờ @Nguyễn Thị Hương ");
    expect(list().query()).toBeNull();
    await userEvent.type(box(), "xem");
    await userEvent.keyboard("{Enter}");
    await vi.waitUntil(() => sent.length === 1);
    expect(sent[0].content).toBe("Nhờ @Nguyễn Thị Hương xem");
    expect(sent[0].mentions).toEqual([{ userId: 3, offset: 4, length: 17 }]);
  });

  test("Tab and a click pick too; Esc only closes the list", async () => {
    await render(inGroup());
    await userEvent.type(box(), "@le");
    await userEvent.keyboard("{Tab}");
    await expect.element(box()).toHaveValue("@Lê Văn Hùng ");
    await userEvent.type(box(), "@ng");
    await page.getByRole("option", { name: "Nguyễn Thị Hương" }).click();
    await expect.element(box()).toHaveValue("@Lê Văn Hùng @Nguyễn Thị Hương ");
    await expect.element(box()).toHaveFocus();
    await userEvent.type(box(), "@");
    await expect.element(list()).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(list()).not.toBeInTheDocument();
    await expect.element(box()).toHaveValue("@Lê Văn Hùng @Nguyễn Thị Hương @");
  });

  test("@all is offered first to the leader and the deputies only, and once", async () => {
    const screen = await render(inGroup());
    await userEvent.type(box(), "@");
    await expect.element(list()).toBeVisible();
    expect(options()).not.toContain(ALL);
    await box().fill("");
    await screen.rerender(inGroup({ permissions: leader }));
    await userEvent.type(box(), "@");
    await expect.element(page.getByRole("option").first()).toHaveTextContent(ALL);
    await userEvent.keyboard("{Enter}");
    await expect.element(box()).toHaveValue("@all ");
    await userEvent.type(box(), "@");
    await expect.element(list()).toBeVisible();
    expect(options()).not.toContain(ALL);
  });

  test("changing a letter of a name takes the mention away, as on Telegram", async () => {
    const { sent } = serve();
    await render(inGroup());
    await userEvent.type(box(), "@le");
    await userEvent.keyboard("{Enter}");
    await userEvent.type(box(), "ơi");
    await expect.element(box()).toHaveValue("@Lê Văn Hùng ơi");
    // Into "Hùng".
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    await userEvent.keyboard("x");
    await expect.element(box()).toHaveValue("@Lê Văn Hùxng ơi");
    await userEvent.keyboard("{Enter}");
    await vi.waitUntil(() => sent.length === 1);
    expect(sent[0].mentions).toEqual([]);
  });

  test("text typed before a mention moves it; Backspace right after it takes it out whole", async () => {
    const { sent } = serve();
    await render(inGroup());
    await userEvent.type(box(), "@le");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Backspace}");
    await expect.element(box()).toHaveValue("@Lê Văn Hùng");
    await userEvent.keyboard("{Backspace}");
    await expect.element(box()).toHaveValue("");

    await userEvent.type(box(), "@ng");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Home}");
    await userEvent.keyboard("Chị ");
    await expect.element(box()).toHaveValue("Chị @Nguyễn Thị Hương ");
    await userEvent.keyboard("{Enter}");
    await vi.waitUntil(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ content: "Chị @Nguyễn Thị Hương", mentions: [{ userId: 3, offset: 4, length: 17 }] });
  });

  test("pasted text makes no mention and opens no list", async () => {
    const { sent } = serve();
    await render(inGroup());
    await box().click();
    const data = new DataTransfer();
    data.setData("text/plain", "@Lê Văn Hùng");
    document.querySelector("textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    await box().fill("@Lê Văn Hùng");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(list().query()).toBeNull();
    await userEvent.keyboard("{Enter}");
    await vi.waitUntil(() => sent.length === 1);
    expect(sent[0].mentions).toEqual([]);
  });

  test("an edit starts from the message's mentions and saves them", async () => {
    const { edited } = serve();
    await render(inGroup({ editing: message(3, "@Lê Văn Hùng xem nhé", [{ userId: 2, offset: 0, length: 12 }]) }));
    await expect.element(box()).toHaveValue("@Lê Văn Hùng xem nhé");
    await userEvent.keyboard("{End} ạ");
    await userEvent.keyboard("{Enter}");
    await vi.waitUntil(() => edited.length === 1);
    expect(edited[0]).toEqual({ content: "@Lê Văn Hùng xem nhé ạ", mentions: [{ userId: 2, offset: 0, length: 12 }] });
  });

  test("the draft keeps its mentions, and gives them back when the conversation is opened again", async () => {
    const { sent } = serve();
    const screen = await render(inGroup());
    await userEvent.type(box(), "@le");
    await userEvent.keyboard("{Enter}");
    await vi.waitUntil(() => readDraftWithMentions(7, 1).mentions.length === 1, { timeout: 2_000 });
    expect(readDraftWithMentions(7, 1)).toEqual({ text: "@Lê Văn Hùng ", mentions: [{ userId: 2, offset: 0, length: 12 }] });

    await screen.rerender(inGroup({ conversationId: 2 }));
    await expect.element(box()).toHaveValue("");
    await screen.rerender(inGroup({ conversationId: 1 }));
    await expect.element(box()).toHaveValue("@Lê Văn Hùng ");
    await userEvent.keyboard("{End}ơi{Enter}");
    await vi.waitUntil(() => sent.length === 1);
    expect(sent[0].mentions).toEqual([{ userId: 2, offset: 0, length: 12 }]);
  });
});
