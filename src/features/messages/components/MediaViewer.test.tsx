import "@/app/globals.css";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { makeStore } from "@/core/store";
import type { ChatAttachmentDto, ChatMessageDto, ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { signedIn } from "@/shared/session/sessionSlice";
import { clearImageCache } from "../lib/imageCache";
import { ChatAttachments } from "./ChatAttachments";
import { ChatMediaGallery } from "./MediaGallery";

afterEach(() => {
  clearImageCache();
  vi.restoreAllMocks();
});

const ME = 1;
const members: ConversationMemberDto[] = [
  { userId: 2, fullName: "Trần Văn Hùng", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
];

function image(id: string): ChatAttachmentDto {
  return { id, kind: "Image", fileName: `${id}.png`, contentType: "image/png", size: 10, width: 800, height: 600, preview: null };
}

function message(id: number, attachments: ChatAttachmentDto[], extra: Partial<ChatMessageDto> = {}): ChatMessageDto {
  return {
    id,
    conversationId: 7,
    kind: "Text",
    senderId: id % 2 === 0 ? ME : 2,
    content: "",
    sentAt: new Date(Date.UTC(2026, 10, 20, 8, id)).toISOString(),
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
    ...extra,
  };
}

/** Newest first, as the thread has them: a1 (oldest), a2 and a3 (one message), a4; and a recalled one, left out. */
const MESSAGES = [
  message(14, [image("gone")], { isRecalled: true }),
  message(13, [image("a4")]),
  message(12, [image("a2"), image("a3")]),
  message(11, [image("a1")]),
];

/** A real image file, which the browser can load and decode. */
const png = () =>
  new Promise<Blob>((resolve) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    canvas.getContext("2d")!.fillRect(0, 0, 40, 30);
    canvas.toBlob((blob) => resolve(blob!), "image/png");
  });

async function show({ reducedMotion = false }: { reducedMotion?: boolean } = {}) {
  vi.spyOn(window, "fetch").mockImplementation(async () => new Response(await png()));
  if (reducedMotion) {
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      query.includes("prefers-reduced-motion")
        ? ({ matches: true, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false } as MediaQueryList)
        : real(query),
    );
  }
  const onGoToMessage = vi.fn();
  const store = makeStore();
  store.dispatch(signedIn({ accessToken: "token", accessTokenExpiresAt: "2099-01-01T00:00:00Z" }));
  await render(
    <Provider store={store}>
      <ChatMediaGallery messages={MESSAGES} members={members} myId={ME} onGoToMessage={onGoToMessage}>
        {MESSAGES.filter((m) => !m.isRecalled).map((m) => (
          <ChatAttachments key={m.id} attachments={m.attachments} messageId={m.id} mine={m.senderId === ME} />
        ))}
      </ChatMediaGallery>
    </Provider>,
  );
  return { onGoToMessage };
}

const thumbnail = (name: string) => page.getByRole("button", { name: `Xem ảnh ${name}` });
const viewer = () => page.getByRole("dialog", { name: "Trình xem ảnh" });
const shownImage = () => page.getByTestId("media-stage").getByRole("img");
const position = () => page.getByTestId("media-position");
const scaleOf = () => Number(shownImage().element().getAttribute("data-scale"));

async function open(name: string) {
  await thumbnail(name).click();
  await expect.element(viewer()).toBeVisible();
}

describe("the image viewer of a conversation", () => {
  test("opens on the image pressed, with its place among the conversation's images, who sent it and its name", async () => {
    await show();
    await open("a2.png");

    await expect.element(shownImage()).toHaveAccessibleName("a2.png");
    // The recalled image is not one of them.
    await expect.element(position()).toHaveTextContent("2 / 4");
    await expect.element(viewer().getByText(/^Bạn · /)).toBeVisible();
    await expect.element(viewer().getByText("a2.png", { exact: true })).toBeVisible();
  });

  test("goes to the images before and after, in the order they were sent, with the arrow keys and buttons", async () => {
    await show();
    await open("a2.png");

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(shownImage()).toHaveAccessibleName("a3.png");
    await expect.element(position()).toHaveTextContent("3 / 4");

    await viewer().getByRole("button", { name: "Ảnh sau" }).click();
    await expect.element(shownImage()).toHaveAccessibleName("a4.png");
    await expect.element(position()).toHaveTextContent("4 / 4");
    // The last one: nothing after it.
    await expect.element(viewer().getByRole("button", { name: "Ảnh sau" })).not.toBeInTheDocument();
    await expect.element(viewer().getByText(/^Trần Văn Hùng · /)).toBeVisible();

    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    await expect.element(shownImage()).toHaveAccessibleName("a1.png");
    await expect.element(position()).toHaveTextContent("1 / 4");
    await expect.element(viewer().getByRole("button", { name: "Ảnh trước" })).not.toBeInTheDocument();
  });

  test("goes to the next image with a swipe to the left", async () => {
    await show();
    await open("a1.png");
    const stage = page.getByTestId("media-stage").element();
    const pointer = (type: string, x: number) =>
      stage.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 9, pointerType: "touch", isPrimary: true, clientX: x, clientY: 400 }));
    pointer("pointerdown", 600);
    pointer("pointermove", 550);
    pointer("pointermove", 450);
    pointer("pointerup", 450);
    await expect.element(position()).toHaveTextContent("2 / 4");
  });

  test("closes with Esc, the focus going back to the image pressed", async () => {
    await show();
    await open("a3.png");
    await userEvent.keyboard("{Escape}");

    await expect.element(viewer()).not.toBeInTheDocument();
    await vi.waitFor(() => expect(document.activeElement).toBe(thumbnail("a3.png").element()));
  });

  test("zooms to twice the size and back with a double click, and shows the next image whole", async () => {
    await show();
    await open("a2.png");
    expect(scaleOf()).toBe(1);

    await shownImage().dblClick();
    await vi.waitFor(() => expect(scaleOf()).toBe(2));
    await shownImage().dblClick();
    await vi.waitFor(() => expect(scaleOf()).toBe(1));

    await viewer().getByRole("button", { name: "Phóng to" }).click();
    await vi.waitFor(() => expect(scaleOf()).toBeGreaterThan(1));
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(shownImage()).toHaveAccessibleName("a3.png");
    expect(scaleOf()).toBe(1);
  });

  test("zooms with the wheel, and back with 0", async () => {
    await show();
    await open("a2.png");
    const stage = page.getByTestId("media-stage").element();
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -200, clientX: 500, clientY: 400 });
    stage.dispatchEvent(wheel);
    // The page under the viewer does not scroll.
    expect(wheel.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(scaleOf()).toBeGreaterThan(1.4));

    await userEvent.keyboard("0");
    await vi.waitFor(() => expect(scaleOf()).toBe(1));
  });

  test("shows the image's message in the conversation on request", async () => {
    const { onGoToMessage } = await show();
    await open("a4.png");
    await viewer().getByRole("button", { name: "Xem trong đoạn chat" }).click();

    expect(onGoToMessage).toHaveBeenCalledWith(13);
    await expect.element(viewer()).not.toBeInTheDocument();
  });

  test("grows the image out of its thumbnail", async () => {
    await show();
    const animate = vi.spyOn(Element.prototype, "animate");
    await open("a1.png");

    await vi.waitFor(() => expect(animate).toHaveBeenCalled());
    const grows = animate.mock.calls.find(([keyframes]) => Array.isArray(keyframes) && String(keyframes[0]?.transform ?? "").includes("scale("));
    expect(grows).toBeDefined();
  });

  test("neither grows nor shrinks anything for readers who asked for less motion", async () => {
    await show({ reducedMotion: true });
    const animate = vi.spyOn(Element.prototype, "animate");
    await open("a2.png");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(position()).toHaveTextContent("3 / 4");
    await userEvent.keyboard("{Escape}");

    await expect.element(viewer()).not.toBeInTheDocument();
    expect(animate).not.toHaveBeenCalled();
  });
});
