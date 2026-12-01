import "@/app/globals.css";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { makeStore } from "@/core/store";
import type { ChatMessageDto } from "@/shared/api/generated/portalApi";
import { MessageItem, type MessageItemProps } from "./MessageItem";
import { OPEN_RULES } from "./MessageMenu";

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: navigation.replace, push: vi.fn(), prefetch: vi.fn() }) }));

afterEach(() => {
  vi.restoreAllMocks();
  navigation.replace.mockReset();
});

const message: ChatMessageDto = {
  id: 5,
  conversationId: 1,
  kind: "Text",
  senderId: 2,
  content: "Họp lúc 3 giờ",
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
  attachments: [],
  reactions: [],
  systemEvent: null,
  eventNames: [],
  mentions: [],
  clientMessageId: null,
  poll: null,
};

async function show(over: Partial<MessageItemProps> = {}) {
  const props: MessageItemProps = {
    message,
    members: [{ userId: 2, fullName: "Lê Bình", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null }],
    isGroup: false,
    myId: 1,
    startsGroup: true,
    endsGroup: true,
    seenBy: [],
    now: Number.POSITIVE_INFINITY,
    onAction: vi.fn(),
    onReact: vi.fn(),
    onShowReactions: vi.fn(),
    onOpenMenu: vi.fn(),
    onReactionMenu: vi.fn(),
    onJumpTo: vi.fn(),
    onVote: vi.fn(async () => {}),
    onAddPollOption: vi.fn(async () => {}),
    onShowPollVotes: vi.fn(),
    ...over,
  };
  // The pointer may be anywhere an earlier test left it: away from where the row will be, which pointing at arms.
  await userEvent.hover(document.documentElement, { position: { x: 5, y: 600 } });
  await render(
    <Provider store={makeStore()}>
      <button type="button">trước</button>
      <MessageItem {...props} />
    </Provider>,
  );
  return props;
}

describe("the actions of a message", () => {
  test("are plain buttons until the row is pointed at, then open the reaction strip and the menu", async () => {
    const props = await show();
    // Nothing of the strip or the menu is built yet.
    expect(document.querySelector("[data-action=more]")?.hasAttribute("aria-haspopup")).toBe(false);

    await page.getByText("Họp lúc 3 giờ").hover();
    await page.getByRole("button", { name: "Bày tỏ cảm xúc" }).click();
    // Telegram's strip: the top seven, more to scroll to, and the way to every emoji.
    const strip = page.getByRole("toolbar", { name: "Bày tỏ cảm xúc" });
    for (const emoji of ["👍", "❤️", "😆", "😮", "😢", "😡", "🙏"]) {
      await expect.element(strip.getByRole("button", { name: `Bày tỏ ${emoji}` })).toBeVisible();
    }
    await expect.element(strip.getByRole("button", { name: "Cảm xúc khác" })).toBeVisible();
    await strip.getByRole("button", { name: "Bày tỏ 👍" }).click();
    expect(props.onReact).toHaveBeenCalledWith(message, "👍", expect.any(Element));

    await page.getByRole("button", { name: "Thêm" }).click();
    await page.getByRole("menuitem", { name: "Ghim" }).click();
    expect(props.onAction).toHaveBeenCalledWith("pin", message);
  });

  test("open the full emoji choice from the strip's round button", async () => {
    await show();
    await page.getByText("Họp lúc 3 giờ").hover();
    await page.getByRole("button", { name: "Bày tỏ cảm xúc" }).click();
    await page.getByRole("button", { name: "Cảm xúc khác" }).click();
    await expect.element(page.getByRole("searchbox", { name: "Tìm biểu tượng cảm xúc" })).toBeVisible();
  });

  test("mark the reader's own reaction in the strip, and picking it again takes it back", async () => {
    const reacted = { ...message, reactions: [{ emoji: "❤️", userIds: [1] }] };
    const props = await show({ message: reacted });
    await page.getByText("Họp lúc 3 giờ").hover();
    await page.getByRole("button", { name: "Bày tỏ cảm xúc" }).click();
    const heart = page.getByRole("toolbar").getByRole("button", { name: "Bày tỏ ❤️" });
    await expect.element(heart).toHaveAttribute("aria-pressed", "true");
    await heart.click();
    expect(props.onReact).toHaveBeenCalledWith(reacted, null, expect.any(Element));
  });

  test("keep the focus on the same action when the keyboard reaches them first", async () => {
    const props = await show();
    await page.getByRole("button", { name: "trước" }).click();
    // The first action of the row.
    await userEvent.keyboard("{Tab}");

    // The plain button that took the focus was replaced by the full one, which has it now.
    await expect.poll(() => (document.activeElement as HTMLElement).getAttribute("data-action")).toBe("react");
    expect(document.querySelector("[data-action=more]")?.hasAttribute("aria-haspopup")).toBe(true);

    await userEvent.keyboard("{Tab}");
    expect((document.activeElement as HTMLElement).getAttribute("data-action")).toBe("reply");
    await userEvent.keyboard("{Enter}");
    expect(props.onAction).toHaveBeenCalledWith("reply", message);
  });

  test("open the reaction picker from the keyboard", async () => {
    await show();
    await page.getByRole("button", { name: "trước" }).click();
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => (document.activeElement as HTMLElement).getAttribute("data-action")).toBe("react");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Bày tỏ ❤️" })).toBeVisible();
  });
});

describe("a message under the pointer", () => {
  test("opens its menu where it is right-clicked, with the text selected in it", async () => {
    const props = await show({ message: { ...message, content: "Xem https://example.com nhé" } });
    const bubble = page.getByText(/^Xem/).element();
    // Select "Xem".
    const range = document.createRange();
    range.setStart(bubble.firstChild!, 0);
    range.setEnd(bubble.firstChild!, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);

    await page.getByRole("link", { name: "https://example.com" }).click({ button: "right" });
    expect(props.onOpenMenu).toHaveBeenCalledWith(
      expect.objectContaining({ id: 5 }),
      expect.objectContaining({ link: "https://example.com", selection: "Xem", x: expect.any(Number), y: expect.any(Number) }),
    );
    getSelection()!.removeAllRanges();
  });

  test("starts selecting with it on a long touch, as Telegram Web's, and not on a short one or one that moves", async () => {
    const onToggleSelect = vi.fn();
    const props = await show({ onToggleSelect });
    const bubble = page.getByText("Họp lúc 3 giờ").element();
    const box = bubble.getBoundingClientRect();
    const touch = (type: string, x = box.left + 10, y = box.top + 5) =>
      bubble.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", isPrimary: true, clientX: x, clientY: y }));

    touch("pointerdown");
    await new Promise((resolve) => setTimeout(resolve, 200));
    touch("pointerup");
    touch("pointerdown");
    touch("pointermove", box.left + 10, box.top + 40);
    await new Promise((resolve) => setTimeout(resolve, 600));
    touch("pointerup");
    expect(onToggleSelect).not.toHaveBeenCalled();

    touch("pointerdown");
    await vi.waitUntil(() => onToggleSelect.mock.calls.length > 0, { timeout: 1_000 });
    expect(onToggleSelect).toHaveBeenCalledWith(message, false);
    touch("pointerup");
    // The click that ends the touch neither toggles it back nor opens the menu.
    (bubble as HTMLElement).click();
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(props.onOpenMenu).not.toHaveBeenCalled();
  });

  test("starts selecting when the browser's own menu of a long touch comes first", async () => {
    const onToggleSelect = vi.fn();
    const props = await show({ onToggleSelect });
    const bubble = page.getByText("Họp lúc 3 giờ").element();
    bubble.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }));
    bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(onToggleSelect).toHaveBeenCalledWith(message, false);
    expect(props.onOpenMenu).not.toHaveBeenCalled();
    bubble.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true }));
  });

  test("a long touch on a reaction's chip lists who chose it, and selects nothing", async () => {
    const onToggleSelect = vi.fn();
    const props = await show({ message: { ...message, reactions: [{ emoji: "👍", userIds: [2] }] }, onToggleSelect });
    const chip = page.getByRole("button", { name: /^👍 1/ }).element();
    chip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }));
    await vi.waitUntil(() => vi.mocked(props.onReactionMenu).mock.calls.length > 0, { timeout: 1_000 });
    chip.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true }));
    expect(onToggleSelect).not.toHaveBeenCalled();
  });

  test("opens its menu on a tap on a touch screen, as Telegram Web's, but not on a click or a tap on its link", async () => {
    const props = await show({ message: { ...message, content: "Xem https://example.com nhé" } });
    const text = page.getByText(/^Xem/).element();
    const tap = (target: Element, x: number, y: number) => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true, clientX: x, clientY: y }));
      target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true, clientX: x, clientY: y }));
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    };

    // On "Xem", not on the link (which would open a tab).
    await page.getByText(/^Xem/).click({ position: { x: 3, y: 3 } });
    expect(props.onOpenMenu).not.toHaveBeenCalled();

    const link = page.getByRole("link").element();
    // Kept from leaving the page; the tap is the link's all the same.
    link.addEventListener("click", (event) => event.preventDefault());
    tap(link, 20, 20);
    expect(props.onOpenMenu).not.toHaveBeenCalled();

    tap(text, 30, 40);
    expect(props.onOpenMenu).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), { x: 30, y: 40 });
  });

  test("is answered by a double click on it, not on its links or reactions", async () => {
    const props = await show({
      message: { ...message, content: "Xem https://example.com nhé", reactions: [{ emoji: "👍", userIds: [2] }] },
    });
    await page.getByRole("link").dblClick();
    await page.getByRole("button", { name: /^👍 1/ }).dblClick();
    expect(props.onAction).not.toHaveBeenCalledWith("reply", expect.anything());

    await page.getByText(/^Xem/).dblClick();
    expect(props.onAction).toHaveBeenCalledWith("reply", expect.objectContaining({ id: 5 }));
    // The double click selected no word.
    expect(getSelection()!.isCollapsed).toBe(true);
  });

  test("offer no reply, by button or double click, where the reader may not send", async () => {
    const props = await show({ isGroup: true, rules: { ...OPEN_RULES, myRole: "Member", canSend: false } });
    await page.getByText("Họp lúc 3 giờ").hover();
    await expect.element(page.getByRole("button", { name: "Bày tỏ cảm xúc" })).toBeInTheDocument();
    expect(page.getByRole("button", { name: "Trả lời" }).query()).toBeNull();
    await page.getByText("Họp lúc 3 giờ").dblClick();
    expect(props.onAction).not.toHaveBeenCalledWith("reply", expect.anything());
  });

  test("of one still on its way has no menu", async () => {
    const props = await show({ message: { ...message, id: -2, senderId: 1, clientMessageId: "c1" } });
    await page.getByText("Họp lúc 3 giờ").click({ button: "right" });
    expect(props.onOpenMenu).not.toHaveBeenCalled();
  });
});

describe("the reactions of a message", () => {
  const members = [
    { userId: 2, fullName: "Lê Bình", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
    { userId: 3, fullName: "Ngô Chi", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
  ];
  const me = { userId: 1, fullName: "Trần Lan", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null };
  const reacted: ChatMessageDto = {
    ...message,
    reactions: [
      { emoji: "❤️", userIds: [2, 1] },
      { emoji: "👍", userIds: [2, 3, 4, 5] },
    ],
  };
  const chip = (emoji: string) => page.getByRole("button", { name: new RegExp("^" + emoji + " [0-9]") });
  const chipEmojis = () => [...document.querySelectorAll<HTMLElement>("[data-reaction]")].map((element) => element.dataset.reaction);

  test("sit inside a text bubble, one chip per emoji, the most chosen first, the time at the end of their line", async () => {
    await show({ message: reacted, members, me });
    const bubble = page.getByText("Họp lúc 3 giờ").element();
    const reactions = document.querySelector("[data-testid=reactions]")!;
    expect(bubble.contains(reactions)).toBe(true);
    expect(reactions.textContent).toMatch(/\d{1,2}:\d{2}/);
    expect(chipEmojis()).toEqual(["👍", "❤️"]);

    // Six people in all: how many chose each, not their faces.
    await expect.element(chip("❤️")).toHaveAccessibleName("❤️ 2 — Lê Bình, Bạn");
    await expect.element(chip("❤️")).toHaveTextContent("2");
    await expect.element(chip("👍")).toHaveTextContent("4");
    // The reader's own is pressed.
    await expect.element(chip("❤️")).toHaveAttribute("aria-pressed", "true");
    await expect.element(chip("👍")).toHaveAttribute("aria-pressed", "false");
  });

  test("show the faces of who chose them while fewer than four people reacted in all", async () => {
    await show({ message: { ...message, reactions: [{ emoji: "❤️", userIds: [2, 1] }, { emoji: "👍", userIds: [3] }] }, members, me });
    expect(chipEmojis()).toEqual(["❤️", "👍"]);
    expect(chip("❤️").element().querySelectorAll("[data-slot=avatar-fallback]")).toHaveLength(2);
    expect(chip("👍").element().querySelectorAll("[data-slot=avatar-fallback]")).toHaveLength(1);
  });

  test("react with the emoji pressed, or take the reader's back when it is theirs; a right click lists who chose it", async () => {
    const props = await show({ message: reacted, members, me });
    await chip("👍").click();
    expect(props.onReact).toHaveBeenLastCalledWith(reacted, "👍");
    await chip("❤️").click();
    expect(props.onReact).toHaveBeenLastCalledWith(reacted, null);

    await chip("👍").click({ button: "right" });
    expect(props.onReactionMenu).toHaveBeenCalledWith(reacted, "👍", chip("👍").element());
    // Not the message's own menu.
    expect(props.onOpenMenu).not.toHaveBeenCalled();
  });

  test("of images alone or large emoji sit under them, outside any bubble", async () => {
    await show({ message: { ...reacted, content: "👍" }, members, me });
    const big = page.getByText("👍", { exact: true }).first().element();
    const reactions = document.querySelector("[data-testid=reactions]")!;
    expect(big.contains(reactions)).toBe(false);
    expect(reactions.getBoundingClientRect().top).toBeGreaterThanOrEqual(big.getBoundingClientRect().bottom - 1);
  });

  test("of a message the server does not have yet do nothing", async () => {
    const props = await show({ message: { ...reacted, id: -3 }, members, me });
    await expect.element(chip("👍")).toHaveAttribute("aria-disabled", "true");
    (chip("👍").element() as HTMLElement).click();
    expect(props.onReact).not.toHaveBeenCalled();
  });

  test("in a dissolved group only list who chose them: no reacting, by a chip or the row's actions", async () => {
    const dissolved = { myRole: "Leader" as const, canSend: false, canPin: false, canReact: false, readOnly: true };
    const props = await show({ message: reacted, members, me, isGroup: true, rules: dissolved });
    await expect.element(chip("👍")).toHaveAttribute("aria-disabled", "true");
    (chip("👍").element() as HTMLElement).click();
    expect(props.onReact).not.toHaveBeenCalled();
    await chip("👍").click({ button: "right", force: true });
    expect(props.onReactionMenu).toHaveBeenCalledWith(reacted, "👍", chip("👍").element());

    await page.getByText("Họp lúc 3 giờ").hover();
    await expect.element(page.getByRole("button", { name: "Thêm" })).toBeInTheDocument();
    expect(page.getByRole("button", { name: "Bày tỏ cảm xúc" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Trả lời" }).query()).toBeNull();
  });

  test("where the reader may not react, only take back their own: no other chip, nor the row's button, reacts", async () => {
    const props = await show({ message: reacted, members, me, isGroup: true, rules: { ...OPEN_RULES, myRole: "Member", canReact: false } });
    await expect.element(chip("👍")).toHaveAttribute("aria-disabled", "true");
    (chip("👍").element() as HTMLElement).click();
    expect(props.onReact).not.toHaveBeenCalled();
    (chip("❤️").element() as HTMLElement).click();
    expect(props.onReact).toHaveBeenCalledWith(reacted, null);

    await page.getByText("Họp lúc 3 giờ").hover();
    await expect.element(page.getByRole("button", { name: "Trả lời" })).toBeInTheDocument();
    expect(page.getByRole("button", { name: "Bày tỏ cảm xúc" }).query()).toBeNull();
  });

  test("grow once when they were new to the reader, unless they asked for less motion", async () => {
    await show({ message: reacted, members, me, popReactions: true });
    expect(chip("👍").element().classList.contains("reaction-pop")).toBe(true);
    expect(getComputedStyle(chip("👍").element()).animationName).toBe(
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "none" : "reaction-pop",
    );
  });
});

describe("a bubble, as Telegram draws it", () => {
  const people = [
    { userId: 2, fullName: "Lê Bình", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
    { userId: 3, fullName: "Ngô Chi", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
  ];
  const bubble = () => document.querySelector<HTMLElement>("[data-bubble]")!;
  const tailOf = () => bubble().querySelector<HTMLElement>(":scope > .bubble-tail")!;
  const corners = (element: HTMLElement) => {
    const style = getComputedStyle(element);
    return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius];
  };
  const picture = { id: "a", kind: "Image", fileName: "a.png", contentType: "image/png", size: 10, width: 800, height: 600, preview: null } as const;
  // Pictures are not downloaded here: their place is kept.
  const noDownloads = () => vi.spyOn(window, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  test("first of a run: no tail, the large corner at its top on the sender's side, the small one at its foot", async () => {
    await show({ startsGroup: true, endsGroup: false });
    expect(bubble().hasAttribute("data-tail")).toBe(false);
    expect(getComputedStyle(tailOf()).display).toBe("none");
    expect(corners(bubble())).toEqual(["15px", "15px", "15px", "5px"]);
  });

  test("in the middle of a run is small on the sender's side", async () => {
    await show({ startsGroup: false, endsGroup: false });
    expect(corners(bubble())).toEqual(["5px", "15px", "15px", "5px"]);
  });

  test("last of a run has the tail at its foot on the sender's side, that corner square, in its colour", async () => {
    await show({ startsGroup: false, endsGroup: true });
    expect(bubble().hasAttribute("data-tail")).toBe(true);
    expect(getComputedStyle(tailOf()).display).toBe("block");
    expect(corners(bubble())).toEqual(["5px", "15px", "15px", "0px"]);
    const tail = tailOf().getBoundingClientRect();
    const box = bubble().getBoundingClientRect();
    expect(tail.left).toBeLessThan(box.left);
    expect(Math.round(tail.bottom)).toBe(Math.round(box.bottom) + 1);
    expect(getComputedStyle(tailOf()).backgroundColor).toBe(getComputedStyle(bubble()).backgroundColor);
  });

  test("of the reader's own is mirrored: the tail on the right", async () => {
    await show({ message: { ...message, senderId: 1 }, startsGroup: true, endsGroup: true });
    expect(bubble().dataset.side).toBe("out");
    expect(corners(bubble())).toEqual(["15px", "15px", "0px", "15px"]);
    expect(tailOf().getBoundingClientRect().right).toBeGreaterThan(bubble().getBoundingClientRect().right);
  });

  test("of a picture alone has no background and no tail; its time is on a pill over the picture's corner", async () => {
    noDownloads();
    await show({ message: { ...message, content: "", attachments: [picture] }, startsGroup: true, endsGroup: true });
    expect(bubble().hasAttribute("data-fill")).toBe(false);
    expect(bubble().hasAttribute("data-tail")).toBe(false);
    const pill = page.getByTestId("time-pill").element();
    expect(pill.textContent).toMatch(/\d{1,2}:\d{2}/);
    const shot = page.getByRole("button", { name: /a\.png/ }).element().getBoundingClientRect();
    const box = pill.getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(shot.right);
    expect(box.bottom).toBeLessThanOrEqual(shot.bottom);
    expect(box.right).toBeGreaterThan(shot.right - 20);
    expect(box.bottom).toBeGreaterThan(shot.bottom - 20);
  });

  test("of a picture with a caption has the picture at its top edge to edge, the caption and the time under it", async () => {
    noDownloads();
    await show({ message: { ...message, attachments: [picture] }, startsGroup: true, endsGroup: true });
    const box = bubble().getBoundingClientRect();
    const shot = page.getByRole("button", { name: /a\.png/ }).element().getBoundingClientRect();
    expect(Math.round(shot.top)).toBe(Math.round(box.top));
    expect(Math.round(shot.left)).toBe(Math.round(box.left));
    expect(Math.round(shot.right)).toBe(Math.round(box.right));
    expect(page.getByTestId("bubble-text").element().getBoundingClientRect().top).toBeGreaterThanOrEqual(shot.bottom - 1);
    expect(bubble().hasAttribute("data-tail")).toBe(true);
    expect(page.getByTestId("time-pill").query()).toBeNull();
  });

  test("of a large emoji is none: the emoji with its time on a pill beside it", async () => {
    await show({ message: { ...message, content: "👍" } });
    expect(document.querySelector("[data-fill]")).toBeNull();
    const emoji = page.getByText("👍", { exact: true }).element().getBoundingClientRect();
    expect(page.getByTestId("time-pill").element().getBoundingClientRect().left).toBeGreaterThanOrEqual(emoji.right);
  });

  test("keeps the time at its bottom right, on the text's last line when there is room", async () => {
    await show({ message: { ...message, editedAt: "2026-11-24T08:05:00Z", pinnedAt: "2026-11-24T08:06:00Z" } });
    const meta = bubble().querySelector<HTMLElement>("[data-testid=meta]")!;
    expect(meta.textContent).toMatch(/^đã sửa\s*\d{1,2}:\d{2}$/);
    expect(meta.querySelector("[aria-label=\"Đã ghim\"]")).not.toBeNull();
    const box = bubble().getBoundingClientRect();
    const at = meta.getBoundingClientRect();
    expect(Math.round(box.right - at.right)).toBe(8);
    expect(at.bottom).toBeLessThanOrEqual(box.bottom);
    // One line: the bubble is no taller than a line of text and its padding.
    expect(box.height).toBeLessThan(36);
    // The copy that keeps its room is unseen and not read out.
    const copy = bubble().querySelector<HTMLElement>(".bubble-meta-spacer")!;
    expect(copy.getAttribute("aria-hidden")).toBe("true");
    expect(getComputedStyle(copy).visibility).toBe("hidden");
  });

  test("never draws the time over the text, wherever its last line ends", async () => {
    const base = "Một dòng chữ khá dài ".repeat(6);
    await show({ message: { ...message, content: base } });
    const text = page.getByTestId("bubble-text").element().firstChild as Text;
    const range = document.createRange();
    let wrapped = false;
    // The last line's end swept across the bubble: a word growing a letter at a time.
    for (let letters = 1; letters <= 50; letters++) {
      text.data = base + "x".repeat(letters);
      range.selectNodeContents(text);
      const meta = bubble().querySelector("[data-testid=meta]")!.getBoundingClientRect();
      const lines = [...range.getClientRects()];
      for (const line of lines) {
        expect(line.right <= meta.left + 0.5 || line.bottom <= meta.top + 0.5 || line.top >= meta.bottom - 0.5).toBe(true);
      }
      // Once, the time had to go to a line of its own, under the text.
      if (Math.max(...lines.map((line) => line.bottom)) <= meta.top + 0.5) wrapped = true;
    }
    expect(wrapped).toBe(true);
  });

  describe("of the reader's own, says how far it got", () => {
    const own = { ...message, senderId: 1 };

    test("sent, while nobody else has read it", async () => {
      await show({ message: own, members: people });
      await expect.element(page.getByRole("img", { name: "Đã gửi" })).toBeVisible();
      expect(page.getByRole("img", { name: "Đã xem" }).query()).toBeNull();
    });

    test("seen, once someone else has read it", async () => {
      await show({ message: own, members: [{ ...people[0], lastReadMessageId: 5 }, people[1]] });
      await expect.element(page.getByRole("img", { name: "Đã xem" })).toBeVisible();
    });

    test("on its way, with a clock", async () => {
      await show({ message: { ...own, id: -2, clientMessageId: "c-1" }, members: [{ ...people[0], lastReadMessageId: 99 }] });
      await expect.element(page.getByRole("status", { name: "Đang gửi…" })).toBeVisible();
      expect(page.getByRole("img", { name: "Đã xem" }).query()).toBeNull();
    });

    test("and nothing on the others' messages", async () => {
      await show({ members: [{ ...people[0], lastReadMessageId: 9 }] });
      expect(bubble().querySelector("[data-status]")).toBeNull();
    });

    test("at the end of the reactions' line when they are inside it", async () => {
      await show({ message: { ...own, reactions: [{ emoji: "👍", userIds: [2] }] }, members: people });
      expect(page.getByTestId("reactions").element().querySelector("[data-status=sent]")).not.toBeNull();
    });
  });

  describe("in a group", () => {
    test("names the sender at the top of the first bubble of their run, in their colour", async () => {
      await show({ isGroup: true, members: people, startsGroup: true });
      const name = page.getByTestId("sender-name").element() as HTMLElement;
      expect(name.textContent).toBe("Lê Bình");
      expect(bubble().contains(name)).toBe(true);
      expect(name.style.getPropertyValue("--peer")).toBe("var(--peer-2)");
      expect(getComputedStyle(name).color).not.toBe(getComputedStyle(bubble()).color);
    });

    test("does not name them again further in the run", async () => {
      await show({ isGroup: true, members: people, startsGroup: false });
      expect(page.getByTestId("sender-name").query()).toBeNull();
    });

    test("does not name the reader", async () => {
      await show({ message: { ...message, senderId: 1 }, isGroup: true, members: people, startsGroup: true });
      expect(page.getByTestId("sender-name").query()).toBeNull();
    });
  });

  test("says it was forwarded at its top, inside it", async () => {
    await show({ message: { ...message, isForwarded: true } });
    const label = page.getByTestId("forwarded").element();
    expect(label.textContent).toContain("Đã chuyển tiếp");
    expect(bubble().contains(label)).toBe(true);
  });

  test("has what it answers in a block of its own above it, as Messenger's, which jumps to it", async () => {
    const props = await show({
      message: { ...message, replyTo: { id: 3, senderId: 3, content: "Mấy giờ họp?", isRecalled: false, attachmentKinds: [], isHidden: false } },
      members: people,
    });
    const quote = page.getByRole("button", { name: /Trả lời Ngô Chi/ });
    expect(bubble().contains(quote.element())).toBe(false);
    expect(quote.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(bubble().getBoundingClientRect().top);
    await quote.click();
    expect(props.onJumpTo).toHaveBeenCalledWith(3);
  });

  test("says only that what it answers is not shown to the reader, when that is from before they joined, and goes nowhere", async () => {
    const props = await show({
      message: { ...message, replyTo: { id: 3, senderId: null, content: "", isRecalled: false, attachmentKinds: [], isHidden: true } },
      members: people,
    });
    const quote = page.getByTestId("reply-hidden");
    await expect.element(quote).toHaveTextContent("Tin nhắn không còn hiển thị với bạn");
    expect(quote.element().tagName).toBe("P");
    expect(quote.element().closest("button")).toBeNull();
    // Only the row's own reply action: no quote naming whom it answers.
    expect(page.getByRole("button", { name: /^Trả lời .+/ }).query()).toBeNull();
    expect(quote.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(bubble().getBoundingClientRect().top);
    await quote.click();
    expect(props.onJumpTo).not.toHaveBeenCalled();
  });

  test("says only that what it answers no longer exists, when that deleted itself since, and goes nowhere", async () => {
    const props = await show({ message: { ...message, replyTo: null, replyRemoved: true }, members: people });
    const quote = page.getByTestId("reply-removed");
    await expect.element(quote).toHaveTextContent("Tin nhắn không còn");
    expect(quote.element().tagName).toBe("P");
    expect(quote.element().closest("button")).toBeNull();
    expect(page.getByRole("button", { name: /^Trả lời .+/ }).query()).toBeNull();
    expect(quote.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(bubble().getBoundingClientRect().top);
    await quote.click();
    expect(props.onJumpTo).not.toHaveBeenCalled();
  });

  test("of a recalled message shows nothing of what it answered, gone or not", async () => {
    await show({ message: { ...message, isRecalled: true, replyTo: null, replyRemoved: true }, members: people });
    await expect.element(page.getByText("Tin nhắn đã bị thu hồi", { exact: true })).toBeVisible();
    expect(page.getByTestId("reply-removed").query()).toBeNull();
  });
});

describe("a line saying a message was pinned", () => {
  const pinLine = (replyTo: ChatMessageDto["replyTo"]): ChatMessageDto => ({
    ...message, id: 9, kind: "System", content: "", systemEvent: "MessagePinned", senderId: 2, replyTo,
  });

  test("takes the reader to the message pinned", async () => {
    const props = await show({ message: pinLine({ id: 3, senderId: 2, content: "Họp lúc 3 giờ", isRecalled: false, attachmentKinds: [], isHidden: false }) });
    await page.getByRole("button", { name: "Lê Bình đã ghim một tin nhắn" }).click();
    expect(props.onJumpTo).toHaveBeenCalledWith(3);
  });

  test.each([
    ["from before the reader joined", { id: 3, senderId: null, content: "", isRecalled: false, attachmentKinds: [], isHidden: true }],
    ["recalled", { id: 3, senderId: 2, content: "", isRecalled: true, attachmentKinds: [], isHidden: false }],
  ] as const)("is plain text when the message pinned is %s", async (_, replyTo) => {
    const props = await show({ message: pinLine({ ...replyTo, attachmentKinds: [] }) });
    const line = page.getByText("Lê Bình đã ghim một tin nhắn");
    await expect.element(line).toBeVisible();
    expect(line.element().closest("button")).toBeNull();
    await line.click();
    expect(props.onJumpTo).not.toHaveBeenCalled();
  });

  test("is plain text, quoting nothing, when the message pinned has deleted itself since", async () => {
    const props = await show({ message: { ...pinLine(null), replyRemoved: true } });
    const line = page.getByText("Lê Bình đã ghim một tin nhắn");
    await expect.element(line).toBeVisible();
    expect(line.element().closest("button")).toBeNull();
    await line.click();
    expect(props.onJumpTo).not.toHaveBeenCalled();
  });
});

describe("who has seen a message, under it", () => {
  test("shows five faces and counts the rest", async () => {
    const readers = Array.from({ length: 8 }, (_, i) => ({
      userId: 10 + i, fullName: `Người ${i + 1}`, avatarUrl: null, isActive: true, lastReadMessageId: 99, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null,
    }));
    await show({ isGroup: true, members: readers, seenBy: readers });
    const row = page.getByLabelText(/^Đã xem/).element();
    expect(row.textContent).toContain("+3");
    expect(row.getAttribute("aria-label")).toContain("Người 8");
  });
});

describe("a recalled message", () => {
  const members = [
    { userId: 2, fullName: "Lê Bình", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
    { userId: 3, fullName: "Ngô Chi", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Leader" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
  ];
  const recalled = (recalledById: number | null): ChatMessageDto => ({ ...message, isRecalled: true, recalledById, content: "" });

  test("says only that it was recalled when its writer did it", async () => {
    await show({ message: recalled(2), members, isGroup: true });
    await expect.element(page.getByText("Tin nhắn đã bị thu hồi", { exact: true })).toBeVisible();
  });

  test("names the leader or deputy who recalled it", async () => {
    await show({ message: recalled(3), members, isGroup: true });
    await expect.element(page.getByText("Tin nhắn đã bị Ngô Chi thu hồi")).toBeVisible();
  });

  test("says the reader did it when they did", async () => {
    await show({ message: recalled(1), members, isGroup: true });
    await expect.element(page.getByText("Bạn đã thu hồi tin nhắn này")).toBeVisible();
  });

  test("says a manager did it when they are no longer in the group", async () => {
    await show({ message: recalled(9), members, isGroup: true });
    await expect.element(page.getByText("Tin nhắn đã bị trưởng nhóm hoặc phó nhóm thu hồi")).toBeVisible();
  });
});

describe("mentions in a message", () => {
  const people = [
    { userId: 2, fullName: "Lê Bình", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Member" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
    { userId: 3, fullName: "Ngô Chi", avatarUrl: null, isActive: true, lastReadMessageId: 0, role: "Deputy" as const, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null },
  ];
  const text = "@Ngô Chi và @Tôi xem @all nhé";
  const mentioning = (senderId = 2): ChatMessageDto => ({
    ...message,
    senderId,
    content: text,
    mentions: [
      { userId: 3, offset: 0, length: 8 },
      { userId: 1, offset: 12, length: 4 },
      { userId: null, offset: 21, length: 4 },
      { userId: 9, offset: 40, length: 3 }, // past the end: left out
    ],
  });
  const spans = () => [...document.querySelectorAll("[data-testid=bubble-text] [data-mention]")];

  test("are drawn apart in a group, the reader's and everyone's marked more in someone else's message", async () => {
    await show({ message: mentioning(), members: people, isGroup: true });
    await expect.element(page.getByTestId("bubble-text")).toHaveTextContent(text);
    expect(spans().map((span) => span.textContent)).toEqual(["@Ngô Chi", "@Tôi", "@all"]);
    expect(spans().map((span) => span.className.includes("bg-accent/15"))).toEqual([false, true, true]);
    expect(spans().every((span) => span.className.includes("font-medium"))).toBe(true);
  });

  test("are not marked more in the reader's own message", async () => {
    await show({ message: mentioning(1), members: people, isGroup: true });
    await expect.element(page.getByTestId("bubble-text")).toHaveTextContent(text);
    expect(spans().some((span) => span.className.includes("bg-accent/15"))).toBe(false);
  });

  test("a colleague's opens their card, from which a direct conversation is opened", async () => {
    vi.spyOn(window, "fetch").mockImplementation(async (input) => {
      const request = input as Request;
      if (request.method === "POST" && request.url.endsWith("/api/Conversations/direct")) return Response.json({ id: 42 });
      return new Response(null, { status: 404 });
    });
    await show({ message: mentioning(), members: people, isGroup: true });
    await page.getByRole("button", { name: "@Ngô Chi" }).click();
    const card = page.getByRole("dialog", { name: "Ngô Chi" });
    await expect.element(card).toBeVisible();
    await expect.element(card.getByText("Phó nhóm")).toBeVisible();
    await card.getByRole("button", { name: "Nhắn tin" }).click();
    await vi.waitUntil(() => navigation.replace.mock.calls.length > 0);
    expect(navigation.replace).toHaveBeenCalledWith("/messages?c=42", { scroll: false });
    // The reader's and everyone's are not buttons.
    expect(page.getByRole("button", { name: "@Tôi" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "@all" }).query()).toBeNull();
  });
});

describe("a message while messages are selected", () => {
  test("has a labelled round checkbox, and a click anywhere on it toggles it instead of opening its link, menu or reply", async () => {
    const onToggleSelect = vi.fn();
    const props = await show({ message: { ...message, content: "Xem https://example.com nhé" }, selecting: true, onToggleSelect });
    const box = page.getByRole("checkbox", { name: "Chọn tin nhắn của Lê Bình: Xem https://example.com nhé" });
    await expect.element(box).not.toBeChecked();
    // No actions beside it, nothing in it reachable.
    expect(document.querySelector("[data-action]")).toBeNull();
    expect(page.getByRole("link").element().closest("[inert]")).not.toBeNull();

    // The row draws what is in it once it is in view (content-visibility): a click lands on what is drawn.
    await expect.element(page.getByTestId("select-row")).toBeVisible();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await page.getByRole("link").click({ force: true });
    expect(onToggleSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 5 }), false);
    expect(location.href).not.toContain("example.com");
    await page.getByText(/^Xem/).click({ force: true, button: "right" });
    await page.getByText(/^Xem/).dblClick({ force: true });
    expect(props.onOpenMenu).not.toHaveBeenCalled();
    expect(props.onAction).not.toHaveBeenCalled();

    await page.getByText(/^Xem/).click({ force: true, modifiers: ["Shift"] });
    expect(onToggleSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 5 }), true);
  });

  test("toggles from the keyboard, by its checkbox, and shows when it is selected", async () => {
    const onToggleSelect = vi.fn();
    await show({ selecting: true, selected: true, onToggleSelect });
    const box = page.getByRole("checkbox", { name: /^Chọn tin nhắn của Lê Bình/ });
    await expect.element(box).toBeChecked();
    expect(document.getElementById("message-5")!.dataset.selected).toBe("true");
    (box.element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), false);
  });

  test("of a line about the group, or one still on its way, has no checkbox and is out of reach", async () => {
    await show({ message: { ...message, id: 9, kind: "System", content: "", systemEvent: "MessagePinned", senderId: 2,
      replyTo: { id: 3, senderId: 2, content: "Họp", isRecalled: false, attachmentKinds: [], isHidden: false } }, selecting: true });
    await expect.element(page.getByText("Lê Bình đã ghim một tin nhắn")).toBeVisible();
    expect(page.getByRole("checkbox").query()).toBeNull();
    expect(document.getElementById("message-9")!.hasAttribute("inert")).toBe(true);
  });

  test("of one still on its way has no checkbox", async () => {
    await show({ message: { ...message, id: -2, senderId: 1, clientMessageId: "c1" }, selecting: true });
    await expect.element(page.getByText("Họp lúc 3 giờ")).toBeVisible();
    expect(page.getByRole("checkbox").query()).toBeNull();
  });
});
