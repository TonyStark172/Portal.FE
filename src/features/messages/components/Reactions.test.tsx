import "@/app/globals.css";
import { useState } from "react";
import { Provider } from "react-redux";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { makeStore } from "@/core/store";
import type { ChatMessageDto, ChatReactorDto, ConversationDto, ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { ALL_ALLOWED } from "../lib/groupRoles";
import { holdReactionFlight, resetReactionFlights } from "../lib/reactionFlight";
import { MAX_DISTINCT_REACTIONS, reactionsLeft, stripReactions } from "../lib/reactions";
import { translate } from "@/shared/i18n/locale";
import { MessageContextMenu, messageMenuEntries, messageRules, type MenuTarget, type MessageMenuContext } from "./MessageMenu";
import { ReactionChips } from "./ReactionChips";
import { ReactionsDialog } from "./ReactionsDialog";
import { ReactorsMenu, type ChipMenuTarget } from "./ReactorsMenu";

beforeEach(() => {
  try {
    localStorage.removeItem("portal_reaction_usage");
  } catch {
    // none
  }
});
afterEach(() => {
  resetReactionFlights();
  vi.restoreAllMocks();
});

const member = (userId: number, fullName: string, lastReadMessageId = 0): ConversationMemberDto =>
  ({ userId, fullName, avatarUrl: null, isActive: true, lastReadMessageId, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null });

const message = {
  id: 5,
  conversationId: 1,
  kind: "Text",
  senderId: 1,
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
  reactions: [
    { emoji: "❤️", userIds: [2, 1] },
    { emoji: "👍", userIds: [3] },
  ],
  systemEvent: null,
  eventNames: [],
  mentions: [],
  clientMessageId: null,
  poll: null,
} satisfies ChatMessageDto;

const reactors: ChatReactorDto[] = [
  { userId: 1, fullName: "Trần Lan", avatarUrl: null, emoji: "❤️", reactedAt: "2026-11-24T08:03:00Z" },
  { userId: 3, fullName: "Ngô Chi", avatarUrl: null, emoji: "👍", reactedAt: "2026-11-24T08:02:00Z" },
  { userId: 2, fullName: "Lê Bình", avatarUrl: null, emoji: "❤️", reactedAt: "2026-11-24T08:01:00Z" },
];

/** The others of a group: Bình and Chi reacted, Dũng has only read it, Em has not got that far. */
const groupMembers = [member(2, "Lê Bình", 5), member(3, "Ngô Chi", 9), member(4, "Phạm Dũng", 7), member(6, "Võ Em", 3)];

const serveReactors = () =>
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    if (input instanceof Request && input.url.endsWith("/api/Conversations/messages/5/reactions")) return Response.json(reactors);
    return new Response(null, { status: 404 });
  });

describe("the reaction strip of a message's menu", () => {
  test("offers the defaults first, then the reader's most used ones once they have some", () => {
    expect(stripReactions(null).slice(0, 7)).toEqual(["👍", "❤️", "😆", "😮", "😢", "😡", "🙏"]);
    localStorage.setItem("portal_reaction_usage", JSON.stringify({ "🔥": 3, "😢": 5 }));
    expect(stripReactions(null).slice(0, 4)).toEqual(["😢", "🔥", "👍", "❤️"]);
    // The reader's own, when none of those, leads.
    expect(stripReactions("🦄")[0]).toBe("🦄");
  });
});

const context = (over: Partial<MessageMenuContext> = {}): MessageMenuContext => ({
  members: groupMembers,
  me: member(1, "Trần Lan"),
  myId: 1,
  isGroup: true,
  myRole: "Member",
  canSend: true,
  canPin: true,
  canReact: true,
  readOnly: false,
  now: Date.parse("2026-11-24T08:01:00Z"),
  ...over,
});

async function openMenu(over: { message?: ChatMessageDto; context?: Partial<MessageMenuContext>; target?: Partial<MenuTarget> } = {}) {
  const props = { onReact: vi.fn(), onAction: vi.fn(), onShowReactions: vi.fn(), onClose: vi.fn() };
  const shown = over.message ?? message;
  function Harness() {
    const [target, setTarget] = useState<MenuTarget | null>({ messageId: shown.id, x: 300, y: 200, ...over.target });
    return (
      <MessageContextMenu
        target={target}
        message={shown}
        context={context(over.context)}
        {...props}
        onClose={() => {
          props.onClose();
          setTarget(null);
        }}
      />
    );
  }
  await render(<Provider store={makeStore()}><Harness /></Provider>);
  return props;
}

describe("the menu of a message", () => {
  test("opens with its entries' top-left corner where it was asked for, the strip just over them, and picking reacts", async () => {
    const props = await openMenu();
    const menu = page.getByTestId("message-menu");
    await expect.element(menu).toBeVisible();
    const strip = page.getByRole("toolbar", { name: "Bày tỏ cảm xúc" });
    const entries = () => page.getByRole("menu").element().closest(".dropdown__popover")!.getBoundingClientRect();
    // Once it has grown in.
    await expect.poll(() => Math.round(entries().left)).toBe(300);
    await expect.poll(() => Math.round(entries().top)).toBe(200);
    expect(Math.round(strip.element().getBoundingClientRect().left)).toBe(300);
    expect(entries().top - strip.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(12);
    const box = strip.element().getBoundingClientRect();
    // Seven cells in full view, the eighth peeking, then the round button.
    const cells = [...strip.element().querySelectorAll("button[aria-pressed]")];
    const scroller = cells[0].parentElement!.getBoundingClientRect();
    expect(cells.filter((cell) => cell.getBoundingClientRect().right <= scroller.right + 0.5)).toHaveLength(7);
    expect(cells[7].getBoundingClientRect().left).toBeLessThan(scroller.right);
    // Over the entries.
    expect(box.bottom).toBeLessThanOrEqual(page.getByRole("menu").element().getBoundingClientRect().top);

    // The reader's own is marked; picking another reacts with it.
    await expect.element(strip.getByRole("button", { name: "Bày tỏ ❤️" })).toHaveAttribute("aria-pressed", "true");
    await strip.getByRole("button", { name: "Bày tỏ 😮" }).click();
    expect(props.onReact).toHaveBeenCalledWith(message, "😮", expect.any(Element));
    await expect.element(menu).not.toBeInTheDocument();
  });

  test("puts the strip under the entries when it would leave the window at the top", async () => {
    await openMenu({ target: { x: 300, y: 20 } });
    const strip = page.getByRole("toolbar", { name: "Bày tỏ cảm xúc" });
    const entries = () => page.getByRole("menu").element().closest(".dropdown__popover")!.getBoundingClientRect();
    await expect.poll(() => Math.round(entries().top)).toBe(20);
    await expect.poll(() => strip.element().getBoundingClientRect().top >= entries().bottom).toBe(true);
    expect(strip.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight);
  });

  test("moves the strip in when it would leave the window at the side", async () => {
    await openMenu({ target: { x: innerWidth - 320, y: 300 } });
    const strip = page.getByRole("toolbar", { name: "Bày tỏ cảm xúc" });
    const entries = () => page.getByRole("menu").element().closest(".dropdown__popover")!.getBoundingClientRect();
    await expect.poll(() => Math.round(entries().left)).toBe(innerWidth - 320);
    await expect.poll(() => strip.element().getBoundingClientRect().right).toBeLessThanOrEqual(innerWidth - 7.5);
    // It starts before the entries now.
    expect(strip.element().getBoundingClientRect().left).toBeLessThan(entries().left);
    expect(strip.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(entries().top);
  });

  test("takes the reader's reaction back when their own is picked again", async () => {
    const props = await openMenu();
    await page.getByRole("toolbar").getByRole("button", { name: "Bày tỏ ❤️" }).click();
    expect(props.onReact).toHaveBeenCalledWith(message, null, expect.any(Element));
  });

  test("turns into the full emoji choice with its round button", async () => {
    await openMenu();
    await page.getByRole("button", { name: "Cảm xúc khác" }).click();
    await expect.element(page.getByRole("searchbox", { name: "Tìm biểu tượng cảm xúc" })).toBeVisible();
    expect(page.getByRole("menu").query()).toBeNull();
  });

  test("goes by the keyboard: the entries by the arrow keys, Tab to the strip, Esc closes", async () => {
    const props = await openMenu();
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("menuitem");
    expect(document.activeElement?.textContent).toContain("Trả lời");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Chuyển tiếp");
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement?.closest("[role=toolbar]")).not.toBeNull();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Bày tỏ /);
    await userEvent.keyboard("{Escape}");
    expect(props.onClose).toHaveBeenCalled();
  });

  test("has the entries of the ⋯ menu, and who reacted with their faces near the end", async () => {
    const props = await openMenu();
    const items = page.getByRole("menuitem").elements().map((item) => item.querySelector("[data-slot=label]")?.textContent);
    expect(items).toEqual([
      "Trả lời", "Chuyển tiếp", "Ghim", "Sao chép", "Chỉnh sửa",
      "3 người đã bày tỏ cảm xúc", "Thu hồi với mọi người", "Chọn", "Gỡ ở phía bạn",
    ]);
    const reactorsItem = page.getByRole("menuitem", { name: "3 người đã bày tỏ cảm xúc" });
    expect(reactorsItem.element().querySelectorAll("[data-slot=avatar-fallback]")).toHaveLength(3);
    await reactorsItem.click();
    expect(props.onShowReactions).toHaveBeenCalledWith(message, "all");
    await expect.element(page.getByTestId("message-menu")).not.toBeInTheDocument();

    const again = await openMenu();
    await page.getByRole("menuitem", { name: "Trả lời" }).click();
    expect(again.onAction).toHaveBeenCalledWith("reply", message);
  });

  test("names the one person who reacted; without reactions, who has seen it", async () => {
    await openMenu({ message: { ...message, reactions: [{ emoji: "👍", userIds: [3] }] } });
    await expect.element(page.getByRole("menuitem", { name: "Chi" })).toBeVisible();
  });

  test("says how many have seen it when nobody reacted, opening the list on them", async () => {
    const props = await openMenu({ message: { ...message, reactions: [] } });
    // Chi and Dũng read on past it; Bình reached it; Em did not.
    await page.getByRole("menuitem", { name: "3 người đã xem" }).click();
    expect(props.onShowReactions).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), "seen");
  });

  test("in a direct conversation says it was seen instead, and lists nobody", async () => {
    await openMenu({ context: { isGroup: false, members: [member(2, "Lê Bình", 5)] } });
    await expect.element(page.getByRole("menuitem", { name: "Đã xem" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: /bày tỏ cảm xúc/ }).query()).toBeNull();
  });

  test("copies what is selected or the link pointed at", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await openMenu({ target: { selection: "lúc 3", link: "https://example.com" } });
    await page.getByRole("menuitem", { name: "Sao chép đoạn đã chọn" }).click();
    expect(writeText).toHaveBeenLastCalledWith("lúc 3");
    await expect.element(page.getByTestId("message-menu")).not.toBeInTheDocument();
    await openMenu({ target: { selection: "lúc 3", link: "https://example.com" } });
    await page.getByRole("menuitem", { name: "Sao chép liên kết" }).click();
    expect(writeText).toHaveBeenLastCalledWith("https://example.com");
  });

  test("once the message carries the most kinds of emoji, offers only those on it, with no way to more", async () => {
    const full = ["👍", "❤️", "😆", "😮", "😢", "🙏", "🔥", "🎉", "👏", "💯", "🤔"];
    expect(full).toHaveLength(MAX_DISTINCT_REACTIONS);
    const props = await openMenu({ message: { ...message, reactions: full.map((emoji, i) => ({ emoji, userIds: [10 + i] })) } });
    const strip = page.getByRole("toolbar", { name: /đã đủ 11 loại cảm xúc/ });
    await expect.element(strip).toBeVisible();
    expect(strip.getByRole("button").elements().map((cell) => cell.getAttribute("aria-label"))).toEqual(full.map((emoji) => `Bày tỏ ${emoji}`));
    expect(page.getByRole("button", { name: "Cảm xúc khác" }).query()).toBeNull();
    await strip.getByRole("button", { name: "Bày tỏ 🔥" }).click();
    expect(props.onReact).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), "🔥", expect.any(Element));
  });

  test("of a message full of kinds still offers any emoji to whoever alone chose one of them, to swap it", () => {
    const kinds = Array.from({ length: MAX_DISTINCT_REACTIONS }, (_, i) => ({ emoji: String.fromCodePoint(0x1f600 + i), userIds: [i === 0 ? 1 : 10 + i] }));
    expect(reactionsLeft({ reactions: kinds }, 1)).toBeNull();
    expect(reactionsLeft({ reactions: kinds }, 99)).toHaveLength(MAX_DISTINCT_REACTIONS);
    expect(reactionsLeft({ reactions: kinds.slice(1) }, 99)).toBeNull();
  });

  test("of a recalled message only selects or removes it, with no strip", async () => {
    await openMenu({ message: { ...message, isRecalled: true, reactions: [] } });
    expect(page.getByRole("menuitem").elements().map((item) => item.textContent)).toEqual(["Chọn", "Gỡ ở phía bạn"]);
    expect(page.getByRole("toolbar").query()).toBeNull();
  });
});

describe("the menu of a message in a group, by the reader's role", () => {
  const inVietnamese = (key: string) => translate(key, "vi-VN");
  // Bình leads the group, Chi is a deputy, Dũng a member; the reader (1) is whatever the test says.
  const people = [
    { ...member(2, "Lê Bình", 5), role: "Leader" as const },
    { ...member(3, "Ngô Chi", 9), role: "Deputy" as const },
    { ...member(4, "Phạm Dũng", 7), role: "Member" as const },
  ];
  const from = (senderId: number): ChatMessageDto => ({ ...message, senderId, reactions: [] });
  type GroupOver = Partial<Omit<ConversationDto, "memberPermissions">> & { memberPermissions?: Partial<ConversationDto["memberPermissions"]> };
  const group = ({ memberPermissions, ...over }: GroupOver = {}): Pick<ConversationDto, "isGroup" | "myRole" | "memberPermissions" | "dissolvedAt"> => ({
    isGroup: true, myRole: "Member", dissolvedAt: null, ...over, memberPermissions: { ...ALL_ALLOWED, ...memberPermissions },
  });
  const labels = (shown: ChatMessageDto, over: GroupOver = {}) =>
    messageMenuEntries(shown, context({ ...messageRules(group(over)), members: people }), inVietnamese).map((entry) => entry.label);

  test("a member recalls only their own messages", () => {
    expect(labels(from(1))).toContain("Thu hồi với mọi người");
    expect(labels(from(4))).not.toContain("Thu hồi với mọi người");
  });

  test("the leader recalls anyone's, a deputy's included", () => {
    expect(labels(from(3), { myRole: "Leader" })).toContain("Thu hồi với mọi người");
    expect(labels(from(4), { myRole: "Leader" })).toContain("Thu hồi với mọi người");
  });

  test("a deputy recalls a member's, or someone's no longer in the group, but not the leader's or another deputy's", () => {
    expect(labels(from(4), { myRole: "Deputy" })).toContain("Thu hồi với mọi người");
    expect(labels(from(99), { myRole: "Deputy" })).toContain("Thu hồi với mọi người");
    expect(labels(from(2), { myRole: "Deputy" })).not.toContain("Thu hồi với mọi người");
    expect(labels(from(3), { myRole: "Deputy" })).not.toContain("Thu hồi với mọi người");
  });

  test("pins only for managers when the group keeps pinning to them", () => {
    expect(labels(from(4), { memberPermissions: { pinMessages: false } })).not.toContain("Ghim");
    expect(labels(from(4), { memberPermissions: { pinMessages: false }, myRole: "Deputy" })).toContain("Ghim");
    expect(labels({ ...from(4), pinnedAt: "2026-11-24T08:00:30Z" }, { memberPermissions: { pinMessages: false }, myRole: "Leader" })).toContain("Bỏ ghim");
  });

  const NOTHING_TO_SEND = { sendMessages: false, sendPhotos: false, sendVideos: false, sendFiles: false, sendPolls: false };

  test("offers no reply to a member who may send nothing, but does when anything at all may be sent", () => {
    expect(labels(from(4), { memberPermissions: NOTHING_TO_SEND })).not.toContain("Trả lời");
    expect(labels(from(4), { memberPermissions: NOTHING_TO_SEND, myRole: "Deputy" })).toContain("Trả lời");
    expect(labels(from(4), { memberPermissions: { ...NOTHING_TO_SEND, sendPolls: true } })).toContain("Trả lời");
    expect(labels(from(4), { memberPermissions: { sendMessages: false } })).toContain("Trả lời");
  });

  test("shows no reaction strip to a member who may not react, but still the entries", async () => {
    const rules = messageRules(group({ memberPermissions: { sendReactions: false } }));
    expect(rules.canReact).toBe(false);
    expect(messageRules(group({ memberPermissions: { sendReactions: false }, myRole: "Deputy" })).canReact).toBe(true);
    await openMenu({ context: { ...rules, members: people } });
    await expect.element(page.getByRole("menuitem", { name: "Trả lời" })).toBeVisible();
    expect(page.getByRole("toolbar").query()).toBeNull();
  });

  test("in a dissolved group keeps only what reads: no strip, no reply, pin, edit or recall", async () => {
    const dissolved = { ...messageRules(group({ myRole: "Leader", dissolvedAt: "2026-11-24T09:00:00Z" })), members: people };
    expect(messageMenuEntries(from(1), context(dissolved), inVietnamese).map((entry) => entry.label)).toEqual([
      "Chuyển tiếp", "Sao chép", "3 người đã xem", "Chọn", "Gỡ ở phía bạn",
    ]);
    await openMenu({ context: dissolved });
    await expect.element(page.getByTestId("message-menu")).toBeVisible();
    expect(page.getByRole("toolbar").query()).toBeNull();
    expect(page.getByRole("menuitem").elements().map((item) => item.querySelector("[data-slot=label]")?.textContent)).toEqual([
      "Chuyển tiếp", "Sao chép", "3 người đã bày tỏ cảm xúc", "Chọn", "Gỡ ở phía bạn",
    ]);
  });
});

describe("a reaction the reader chooses", () => {
  const motion = (reduced: boolean) => {
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      query.includes("prefers-reduced-motion") ? ({ ...real(query), matches: reduced, media: query } as MediaQueryList) : real(query),
    );
  };

  async function chooseFrom(source: Element) {
    function Harness() {
      const [reactions, setReactions] = useState([{ emoji: "👍", userIds: [3] }]);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              holdReactionFlight(5, "🔥", source);
              setReactions([...reactions, { emoji: "🔥", userIds: [1] }]);
            }}
          >
            Chọn
          </button>
          <ReactionChips
            messageId={5}
            reactions={reactions}
            members={groupMembers}
            myId={1}
            me={member(1, "Trần Lan")}
            place="outside"
            onToggle={() => {}}
            onMenu={() => {}}
          />
        </>
      );
    }
    await render(<Provider store={makeStore()}><Harness /></Provider>);
    await page.getByRole("button", { name: "Chọn" }).click();
  }

  const flights = () => document.querySelectorAll("#reaction-flights .reaction-flight").length;
  const fireChip = () => document.querySelector<HTMLElement>('[data-reaction="🔥"]');

  test("flies to its chip from where it was picked, the chip shown as it lands, then a burst", async () => {
    motion(false);
    const source = document.body.appendChild(Object.assign(document.createElement("span"), { textContent: "🔥" }));
    source.style.cssText = "position:fixed;left:400px;top:400px;font-size:28px";
    await chooseFrom(source);
    expect(flights()).toBe(1);
    expect(fireChip()!.style.visibility).toBe("hidden");
    await vi.waitUntil(() => flights() === 0 && fireChip()!.style.visibility === "", { timeout: 2_000 });
    expect(document.querySelectorAll("#reaction-flights .reaction-burst")).toHaveLength(1);
    source.remove();
  });

  test("is just there for readers who asked for less motion", async () => {
    motion(true);
    const source = document.body.appendChild(Object.assign(document.createElement("span"), { textContent: "🔥" }));
    await chooseFrom(source);
    expect(flights()).toBe(0);
    expect(fireChip()!.style.visibility).toBe("");
    expect(document.querySelectorAll("#reaction-flights .reaction-burst")).toHaveLength(0);
    source.remove();
  });
});

async function openReactorsMenu() {
  serveReactors();
  const onShowReactions = vi.fn();
  const chip = document.body.appendChild(Object.assign(document.createElement("button"), { textContent: "❤️ 2" }));
  chip.style.cssText = "position:fixed;left:200px;top:400px";
  const target: ChipMenuTarget = { messageId: 5, emoji: "❤️", chip };
  await render(
    <Provider store={makeStore()}>
      <ReactorsMenu target={target} message={message} onShowReactions={onShowReactions} onClose={() => {}} />
    </Provider>,
  );
  return { onShowReactions, chip };
}

describe("a reaction's chip", () => {
  test("names at most ten of who chose it, then how many more", async () => {
    const many = Array.from({ length: 13 }, (_, i) => member(20 + i, `Người ${i + 1}`));
    await render(
      <Provider store={makeStore()}>
        <ReactionChips
          messageId={5}
          reactions={[{ emoji: "👍", userIds: many.map((m) => m.userId) }]}
          members={many}
          myId={1}
          me={member(1, "Trần Lan")}
          place="outside"
          onToggle={() => {}}
          onMenu={() => {}}
        />
      </Provider>,
    );
    const label = page.getByRole("button", { name: /^👍 13/ }).element().getAttribute("aria-label")!;
    expect(label).toContain("Người 10 và 3 người khác");
    expect(label).not.toContain("Người 11");
  });
});

describe("the chips of a member who may not react", () => {
  test("take back only the reader's own reaction; the others' do nothing", async () => {
    const onToggle = vi.fn();
    await render(
      <Provider store={makeStore()}>
        <ReactionChips
          messageId={5}
          reactions={message.reactions}
          members={groupMembers}
          myId={1}
          me={member(1, "Trần Lan")}
          place="outside"
          onlyTakeBack
          onToggle={onToggle}
          onMenu={() => {}}
        />
      </Provider>,
    );
    const thumbs = page.getByRole("button", { name: /^👍/ });
    await expect.element(thumbs).toHaveAttribute("aria-disabled", "true");
    (thumbs.element() as HTMLElement).click();
    expect(onToggle).not.toHaveBeenCalled();
    const heart = page.getByRole("button", { name: /^❤️/ });
    expect(heart.element().getAttribute("aria-disabled")).toBeNull();
    await heart.click();
    expect(onToggle).toHaveBeenCalledWith("❤️");
  });
});

describe("the menu of a reaction's chip", () => {
  test("names who chose the emoji, the latest first, over the chip, and opens the full list on its tab", async () => {
    const { onShowReactions, chip } = await openReactorsMenu();
    const menu = page.getByTestId("reactors-menu");
    await expect.element(menu.getByText("Trần Lan")).toBeVisible();
    const names = [...menu.element().querySelectorAll("li")].map((row) => row.textContent);
    expect(names[0]).toContain("Trần Lan");
    expect(names[1]).toContain("Lê Bình");
    expect(names).toHaveLength(2);
    expect(menu.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(chip.getBoundingClientRect().top);

    await page.getByRole("menuitem", { name: "Xem tất cả cảm xúc" }).click();
    expect(onShowReactions).toHaveBeenCalledWith(message, "❤️");
    chip.remove();
  });
});

async function openDialog(over: { members?: ConversationMemberDto[]; isGroup?: boolean; tab?: string; message?: ChatMessageDto } = {}) {
  serveReactors();
  await render(
    <Provider store={makeStore()}>
      <ReactionsDialog
        message={over.message ?? message}
        members={over.members ?? groupMembers}
        isGroup={over.isGroup ?? true}
        tab={over.tab ?? "all"}
        onClose={() => {}}
      />
    </Provider>,
  );
}

describe("the list of who reacted to a message", () => {
  const rows = () => [...document.querySelectorAll("[role=tabpanel] li")].map((row) => row.textContent ?? "");

  test("has chip tabs: everyone in the list (who reacted or saw it), each emoji with its count, then who saw it", async () => {
    await openDialog();
    await expect.element(page.getByRole("tab", { name: "Tất cả: 4" })).toHaveAttribute("aria-selected", "true");
    const tabs = page.getByRole("tab").elements().map((tab) => tab.getAttribute("aria-label"));
    // Bình, Chi and Dũng have read it.
    expect(tabs).toEqual(["Tất cả: 4", "❤️: 2", "👍: 1", "Đã xem: 3"]);
    // Said in words, not as a heart that reads as a count of hearts.
    await expect.element(page.getByRole("tab", { name: "Tất cả: 4" })).toHaveTextContent("Tất cả 4");
    await expect.element(page.getByRole("tab", { name: "Đã xem: 3" })).toHaveTextContent("Đã xem 3");
  });

  test("lists who reacted first with when, then who only saw it", async () => {
    await openDialog();
    await vi.waitUntil(() => rows().length > 0);
    expect(rows()).toHaveLength(4);
    expect(rows()[0]).toContain("Trần Lan");
    expect(rows()[3]).toContain("Phạm Dũng");
    expect(rows()[3]).toContain("Đã xem");
    expect(rows().some((row) => row.includes("Võ Em"))).toBe(false);

    await page.getByRole("tab", { name: "👍: 1" }).click();
    await vi.waitUntil(() => rows().length === 1);
    expect(rows()[0]).toContain("Ngô Chi");

    await page.getByRole("tab", { name: "Đã xem: 3" }).click();
    await vi.waitUntil(() => rows().length === 3);
    // Who reacted among them, with their emoji.
    ["Ngô Chi", "Lê Bình", "Phạm Dũng"].forEach((name, index) => expect(rows()[index]).toContain(name));
    expect(rows()[0]).toContain("👍");
  });

  test("opens on the tab asked for, and has no rows to press", async () => {
    await openDialog({ tab: "❤️" });
    await expect.element(page.getByRole("tab", { name: "❤️: 2" })).toHaveAttribute("aria-selected", "true");
    await vi.waitUntil(() => rows().length === 2);
    expect(document.querySelector("[role=tabpanel] button")).toBeNull();
  });

  test("in a direct conversation has no tab of who saw it", async () => {
    await openDialog({ isGroup: false, members: [member(2, "Lê Bình", 9)] });
    await expect.element(page.getByRole("tab", { name: "Tất cả: 3" })).toBeVisible();
    expect(page.getByRole("tab", { name: /^Đã xem/ }).query()).toBeNull();
  });
});

describe("the menu of a message that deletes itself", () => {
  const now = Date.parse("2026-11-24T08:01:00Z");
  const expiring = (ms: number): ChatMessageDto => ({ ...message, expiresAt: new Date(now + ms).toISOString() });

  test("says how long it has left under removing it, at the menu's foot", async () => {
    await openMenu({ message: expiring(6 * 86_400_000 + 3_600_000) });
    const items = page.getByRole("menuitem").elements();
    const last = items.at(-1)!;
    expect(last.querySelector("[data-slot=label]")?.textContent).toBe("Gỡ ở phía bạn");
    expect(last.textContent).toContain("Tự xoá sau 6 ngày");
    expect(items.slice(0, -1).some((item) => item.textContent?.includes("Tự xoá"))).toBe(false);
  });

  test.each([
    [23 * 3_600_000 + 59 * 60_000, "Tự xoá sau 23 giờ"],
    [5 * 60_000 + 30_000, "Tự xoá sau 5 phút"],
    [20_000, "Tự xoá sau dưới 1 phút"],
  ])("counts down in hours, minutes, then under a minute (%i ms left)", async (left, said) => {
    await openMenu({ message: expiring(left) });
    await expect.element(page.getByTestId("auto-delete-remaining")).toHaveTextContent(said);
  });

  test("says nothing for a message that does not", async () => {
    await openMenu();
    expect(page.getByTestId("auto-delete-remaining").query()).toBeNull();
  });
});
