import "@/app/globals.css";
import { useState } from "react";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import { portalApi, type ConversationDto, type SharedChatContentCountsDto, type SharedChatItemDto, type SharedChatItemPage } from "@/shared/api/generated/portalApi";
import { emitHubSignal } from "@/shared/realtime/hub";
import { ALL_ALLOWED } from "../lib/groupRoles";
import { SharedContentPanel, type SharedTab } from "./SharedContentPanel";

afterEach(() => vi.restoreAllMocks());

const conversation: ConversationDto = {
  id: 7,
  isGroup: true,
  name: "Dự án",
  members: [{ userId: 2, fullName: "Lê Bình", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null }],
  lastMessage: null,
  unreadCount: 0,
  lastReadMessageId: 0,
  lastMessageAt: null,
  unreadReactionCount: 0,
  unreadReactionMessageIds: [],
  unreadMentionCount: 0,
  unreadMentionMessageIds: [],
  newMembersSeeHistory: true,
  isMuted: false,
  myRole: "Leader",
  photoUrl: null,
  memberPermissions: ALL_ALLOWED,
  dissolvedAt: null,
  autoDeleteSeconds: 0,
};

const sentAt = "2026-11-20T08:00:00Z";
const pages: Record<string, SharedChatItemPage> = {
  Media: {
    items: [
      { messageId: 31, senderId: 2, sentAt, url: null, attachment: { id: "a1", kind: "Image", fileName: "anh.png", contentType: "image/png", size: 10, width: 800, height: 600, preview: null } },
      { messageId: 31, senderId: 2, sentAt, url: null, attachment: { id: "a2", kind: "Video", fileName: "clip.mp4", contentType: "video/mp4", size: 20, width: null, height: null, preview: null } },
    ],
    nextBefore: null,
  },
  Files: {
    items: [
      { messageId: 30, senderId: 1, sentAt, url: null, attachment: { id: "f1", kind: "Attachment", fileName: "bao-cao.pdf", contentType: "application/pdf", size: 2048, width: null, height: null, preview: null } },
    ],
    nextBefore: null,
  },
  Links: { items: [], nextBefore: null },
};

/** What the counts say: as many as the pages above, unless a test says otherwise ("pending": not answered yet). */
let counts: SharedChatContentCountsDto | "pending" = { media: 2, files: 1, links: 0 };
/** Answers the requests of the list of a kind, other than the fixed pages above (`before` is the further page asked for). */
let answer: ((kind: string, before: string | null) => SharedChatItemPage | "pending" | undefined) | null = null;
const requests: string[] = [];

function mockServer() {
  requests.length = 0;
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname.endsWith("/api/Conversations/7/shared/counts")) {
      requests.push("counts");
      return counts === "pending" ? new Promise<Response>(() => {}) : Response.json(counts);
    }
    const kind = url.searchParams.get("kind");
    if (url.pathname.endsWith("/api/Conversations/7/shared") && kind) {
      const before = url.searchParams.get("before");
      requests.push(`${kind}${before ? ` before ${before}` : ""}`);
      const answered = answer?.(kind, before);
      if (answered === "pending") return new Promise<Response>(() => {});
      return Response.json(answered ?? pages[kind]);
    }
    return new Response(null, { status: 404 });
  });
}

async function open(initial: SharedTab, store = makeStore()) {
  mockServer();
  const onJumpTo = vi.fn();
  const onTab = vi.fn();
  function Harness() {
    const [tab, setTab] = useState<SharedTab>(initial);
    const choose = (next: SharedTab) => {
      onTab(next);
      setTab(next);
    };
    return (
      <SharedContentPanel conversation={conversation} myId={1} tab={tab} onTab={choose} onJumpTo={onJumpTo} onBack={() => {}} onClose={() => {}} />
    );
  }
  const screen = await render(
    <Provider store={store}>
      {/* As beside a conversation: the panel as tall as the page, its lists scrolling inside it. */}
      <div className="flex h-[600px]">
        <Harness />
      </div>
    </Provider>,
  );
  return { onJumpTo, onTab, store, screen };
}

const tabNames = () => page.getByRole("tab").all().map((tab) => tab.element().textContent);

afterEach(() => {
  counts = { media: 2, files: 1, links: 0 };
  answer = null;
});

describe("what was shared in a conversation", () => {
  test("shows photos and videos as tiles, each one shown in the chat on request", async () => {
    const { onJumpTo } = await open("media");
    await expect.element(page.getByRole("button", { name: "Xem ảnh anh.png" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Phát video clip.mp4" })).toBeVisible();
    await page.getByRole("button", { name: "Xem trong đoạn chat" }).first().click();
    expect(onJumpTo).toHaveBeenCalledWith(31);
  });

  test("lists the files with their size and who sent them, under their own tab", async () => {
    await open("media");
    await page.getByRole("tab", { name: /^File/ }).click();
    await expect.element(page.getByText("bao-cao.pdf")).toBeVisible();
    await expect.element(page.getByText(/2 KB · Bạn/)).toBeVisible();
    expect(page.getByRole("button", { name: "Xem ảnh anh.png" }).query()).toBeNull();
  });

  test("shows the blurred tiny copy of a photo while its smaller copy is not there, a placeholder for one without", async () => {
    const preview = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
    const [photo, video] = pages.Media.items;
    pages.Media = {
      ...pages.Media,
      items: [
        { ...photo, attachment: { ...photo.attachment!, preview } },
        video,
        { ...photo, attachment: { ...photo.attachment!, id: "a3", fileName: "khac.png" } },
      ],
    };
    try {
      await open("media");
      const withPreview = page.getByRole("button", { name: "Xem ảnh anh.png" });
      await expect.element(withPreview).toBeVisible();
      const blurred = withPreview.element().querySelector<HTMLImageElement>('img[src^="data:"]');
      expect(blurred?.src).toBe(preview);
      expect(blurred?.getAttribute("aria-hidden")).toBe("true");
      expect(withPreview.element().querySelector(".skeleton")).toBeNull();
      const without = page.getByRole("button", { name: "Xem ảnh khac.png" }).element();
      expect(without.querySelector(".skeleton")).not.toBeNull();
      expect(without.querySelector('img[src^="data:"]')).toBeNull();
    } finally {
      pages.Media = { ...pages.Media, items: [photo, video] };
    }
  });
});

describe("the tabs of what was shared", () => {
  test("say how many each holds, and a kind with none has no tab", async () => {
    await open("media");
    await expect.element(page.getByRole("tab", { name: "Ảnh/video 2" })).toBeVisible();
    await expect.element(page.getByRole("tab", { name: "File 1" })).toBeVisible();
    expect(tabNames()).toEqual(["Ảnh/video 2", "File 1"]);
  });

  test("open on the first kind with something when the one asked for has nothing", async () => {
    counts = { media: 0, files: 1, links: 0 };
    const { onTab } = await open("links");
    await expect.element(page.getByRole("tab", { name: "File 1" })).toHaveAttribute("aria-selected", "true");
    await expect.element(page.getByText("bao-cao.pdf")).toBeVisible();
    expect(tabNames()).toEqual(["File 1"]);
    expect(onTab).toHaveBeenCalledWith("files");
  });

  test("are the three as before, with what is said for none, when nothing was shared at all", async () => {
    counts = { media: 0, files: 0, links: 0 };
    await open("links");
    await expect.element(page.getByText("Chưa có liên kết nào.")).toBeVisible();
    expect(tabNames()).toEqual(["Ảnh/video", "File", "Liên kết"]);
  });

  test("are the three as before while the counts are on their way", async () => {
    counts = "pending";
    await open("files");
    await expect.element(page.getByText("bao-cao.pdf")).toBeVisible();
    expect(tabNames()).toEqual(["Ảnh/video", "File", "Liên kết"]);
    await expect.element(page.getByRole("tab", { name: "File" })).toHaveAttribute("aria-selected", "true");
  });

  test("follow the counts read again with the conversation's details", async () => {
    const { store } = await open("media");
    await expect.element(page.getByRole("tab", { name: "File 1" })).toBeVisible();
    counts = { media: 3, files: 1, links: 4 };
    store.dispatch(portalApi.util.invalidateTags(["Conversations"]));
    await expect.element(page.getByRole("tab", { name: "Liên kết 4" })).toBeVisible();
    expect(tabNames()).toEqual(["Ảnh/video 3", "File 1", "Liên kết 4"]);
  });
});

const fileItem = (messageId: number): SharedChatItemDto => ({
  messageId,
  senderId: 2,
  sentAt,
  url: null,
  attachment: { id: `f${messageId}`, kind: "Attachment", fileName: `file-${messageId}.pdf`, contentType: "application/pdf", size: 2048, width: null, height: null, preview: null },
});
const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
const filesPage = (ids: number[], nextBefore: number | null): SharedChatItemPage => ({ items: ids.map(fileItem), nextBefore });

describe("a shared list kept up to date", () => {
  test("is shown at once from what was read when opened again, and brought up to date behind it", async () => {
    const { store, screen } = await open("files");
    await expect.element(page.getByText("bao-cao.pdf")).toBeVisible();
    await screen.unmount();

    answer = () => "pending";
    await open("files", store);
    await expect.element(page.getByText("bao-cao.pdf")).toBeVisible();
    expect(page.getByRole("status", { name: "Đang tải nội dung đã chia sẻ" }).query()).toBeNull();
    // Only its first page is asked for again, behind what is shown.
    await expect.poll(() => requests.filter((r) => r.startsWith("Files"))).toEqual(["Files"]);
  });

  test("puts what comes on top while the reader is further down, keeping their place and the pages below", async () => {
    counts = { media: 0, files: 60, links: 0 };
    answer = (kind, before) => (kind !== "Files" ? undefined : before === "71" ? filesPage(range(70, 41), null) : filesPage(range(100, 71), 71));
    await open("files");
    const panel = page.getByRole("tabpanel").element() as HTMLElement;
    await expect.element(page.getByText("file-100.pdf")).toBeVisible();
    // Down to the second page.
    panel.scrollTop = panel.scrollHeight;
    await expect.element(page.getByText("file-41.pdf")).toBeInTheDocument();
    panel.scrollTop = 600;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rowTop = (id: number) => page.getByText(`file-${id}.pdf`).element().getBoundingClientRect().top;
    const inView = [...panel.querySelectorAll<HTMLElement>("[data-message-id]")].find((row) => row.getBoundingClientRect().bottom > panel.getBoundingClientRect().top + 20)!;
    const id = Number(inView.dataset.messageId);
    const before = rowTop(id);

    answer = (kind, b) => (kind !== "Files" ? undefined : b === null ? filesPage(range(102, 73), 73) : undefined);
    requests.length = 0;
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: 102 });

    await expect.element(page.getByText("file-102.pdf")).toBeInTheDocument();
    expect(page.getByText("file-41.pdf").query()).not.toBeNull();
    expect(Math.abs(rowTop(id) - before)).toBeLessThan(1);
    expect(requests).toEqual(["Files"]);
  });

  test("shows what comes at the top when the reader is there", async () => {
    answer = (kind) => (kind === "Files" ? filesPage([30], null) : undefined);
    await open("files");
    await expect.element(page.getByText("file-30.pdf")).toBeVisible();
    answer = (kind) => (kind === "Files" ? filesPage([32, 30], null) : undefined);
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: 32 });
    await expect.element(page.getByText("file-32.pdf")).toBeVisible();
    expect(page.getByRole("tabpanel").element().scrollTop).toBe(0);
  });
});

describe("the links shared in a conversation", () => {
  test("open in a new tab, named by their site", async () => {
    pages.Links = {
      items: [{ messageId: 40, senderId: 2, sentAt, attachment: null, url: "https://www.example.com/tai-lieu?id=1" }],
      nextBefore: null,
    };
    counts = { media: 2, files: 1, links: 1 };
    const { onJumpTo } = await open("links");
    const link = page.getByRole("link", { name: /example\.com/ });
    await expect.element(link).toHaveAttribute("href", "https://www.example.com/tai-lieu?id=1");
    await expect.element(link).toHaveAttribute("target", "_blank");
    await expect.element(page.getByText("Lê Bình", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Xem trong đoạn chat" }).click();
    expect(onJumpTo).toHaveBeenCalledWith(40);
  });
});
