import "@/app/globals.css";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import type { ChatMessageDto } from "@/shared/api/generated/portalApi";
import { SelectionBar } from "./SelectionBar";

afterEach(() => vi.restoreAllMocks());

const message = (id: number, over: Partial<ChatMessageDto> = {}): ChatMessageDto => ({
  id,
  conversationId: 7,
  kind: "Text",
  senderId: 2,
  content: `Tin ${id}`,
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
  ...over,
});

async function showBar(messages: ChatMessageDto[], recallable = 0) {
  const props = {
    messages,
    recallable,
    onClear: vi.fn(),
    onForward: vi.fn(),
    onDelete: vi.fn(async (forEveryone: boolean) => forEveryone),
  };
  await render(<SelectionBar {...props} />);
  return props;
}

const forward = () => page.getByTestId("forward-selected");
const deleteButton = () => page.getByRole("button", { name: "Xoá", exact: true });

describe("the selection's bar", () => {
  test("says how many are selected (announced), clears them, and forwards them", async () => {
    const props = await showBar([message(2), message(1)]);
    await expect.element(page.getByRole("status")).toHaveTextContent("Đã chọn 2 tin nhắn");
    await page.getByRole("button", { name: "Bỏ chọn" }).click();
    expect(props.onClear).toHaveBeenCalled();
    await forward().click();
    expect(props.onForward).toHaveBeenCalled();
  });

  test("holds Forward back, saying why, while a poll is selected", async () => {
    const props = await showBar([message(2), message(1, { kind: "Poll" })]);
    await expect.element(forward()).toHaveAttribute("aria-disabled", "true");
    await expect.element(forward()).toHaveAccessibleDescription("Không chuyển tiếp được bình chọn: hãy bỏ chọn nó.");
    // Still reachable, to say why (Playwright takes aria-disabled for disabled).
    await forward().click({ force: true });
    expect(props.onForward).not.toHaveBeenCalled();
  });

  test("copies their texts, the oldest first", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await showBar([message(2), message(1)]);
    await page.getByRole("button", { name: "Sao chép" }).click();
    expect(write).toHaveBeenCalledWith("Tin 1\n\nTin 2");
  });

  test("offers no copy when none has text", async () => {
    await showBar([message(1, { content: "", isRecalled: true })]);
    await expect.element(page.getByRole("status")).toHaveTextContent("Đã chọn 1 tin nhắn");
    expect(page.getByRole("button", { name: "Sao chép" }).query()).toBeNull();
  });
});

describe("deleting the selected messages", () => {
  test("when every one can be recalled, recalls them for everyone by default, or removes them on the reader's side", async () => {
    const props = await showBar([message(2), message(1)], 2);
    await deleteButton().click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByRole("heading")).toHaveTextContent("Xoá 2 tin nhắn?");
    await expect.element(dialog.getByRole("radio", { name: "Thu hồi với mọi người" })).toBeChecked();
    await dialog.getByRole("button", { name: "Xoá" }).click();
    await vi.waitUntil(() => props.onDelete.mock.calls.length > 0);
    expect(props.onDelete).toHaveBeenLastCalledWith(true);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

    await deleteButton().click();
    await page.getByRole("alertdialog").getByText("Chỉ xoá phía tôi").click();
    await expect.element(page.getByRole("radio", { name: "Chỉ xoá phía tôi" })).toBeChecked();
    await page.getByRole("alertdialog").getByRole("button", { name: "Xoá" }).click();
    await vi.waitUntil(() => props.onDelete.mock.calls.length > 1);
    expect(props.onDelete).toHaveBeenLastCalledWith(false);
  });

  test("when some can be recalled, says how many, and recalls those only if the reader ticks it (Telegram's default)", async () => {
    const props = await showBar([message(3), message(2), message(1)], 1);
    await deleteButton().click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("1/3 tin có thể thu hồi với mọi người; phần còn lại chỉ xoá phía bạn.");
    const recall = dialog.getByRole("checkbox", { name: "Thu hồi 1 tin với mọi người" });
    await expect.element(recall).not.toBeChecked();
    await dialog.getByRole("button", { name: "Xoá" }).click();
    await vi.waitUntil(() => props.onDelete.mock.calls.length > 0);
    expect(props.onDelete).toHaveBeenLastCalledWith(false);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

    // Asked again, unticked again.
    await deleteButton().click();
    await expect.element(page.getByRole("checkbox", { name: "Thu hồi 1 tin với mọi người" })).not.toBeChecked();
    await page.getByRole("alertdialog").getByText("Thu hồi 1 tin với mọi người").click();
    await expect.element(page.getByRole("checkbox", { name: "Thu hồi 1 tin với mọi người" })).toBeChecked();
    await page.getByRole("alertdialog").getByRole("button", { name: "Xoá" }).click();
    await vi.waitUntil(() => props.onDelete.mock.calls.length > 1);
    expect(props.onDelete).toHaveBeenLastCalledWith(true);
  });

  test("when none can be recalled, says they go on the reader's side only", async () => {
    const props = await showBar([message(1)], 0);
    await deleteButton().click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByRole("heading")).toHaveTextContent("Xoá tin nhắn?");
    await expect.element(dialog).toHaveTextContent("Tin nhắn này sẽ chỉ bị xoá ở phía bạn; người khác vẫn thấy.");
    expect(dialog.getByRole("radio").query()).toBeNull();
    expect(dialog.getByRole("checkbox").query()).toBeNull();
    await dialog.getByRole("button", { name: "Xoá phía bạn" }).click();
    await vi.waitUntil(() => props.onDelete.mock.calls.length > 0);
    expect(props.onDelete).toHaveBeenLastCalledWith(false);
  });
});

describe("the selection's keys, as Telegram Desktop's", () => {
  test("Ctrl+C copies the selected texts and Delete asks to delete them", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await showBar([message(2), message(1)], 0);
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("{Control>}c{/Control}");
    expect(write).toHaveBeenCalledWith("Tin 1\n\nTin 2");

    await userEvent.keyboard("{Delete}");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    // In the dialog the keys are its own: no second dialog, nothing copied again.
    await userEvent.keyboard("{Delete}");
    await userEvent.keyboard("{Control>}c{/Control}");
    expect(write).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("[role=alertdialog]")).toHaveLength(1);
  });

  test("leave a text field's keys to it", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const field = document.createElement("input");
    field.setAttribute("aria-label", "Tìm");
    document.body.append(field);
    try {
      await showBar([message(1)], 0);
      field.focus();
      await userEvent.keyboard("{Control>}c{/Control}");
      await userEvent.keyboard("{Delete}");
      expect(write).not.toHaveBeenCalled();
      expect(page.getByRole("alertdialog").query()).toBeNull();
    } finally {
      field.remove();
    }
  });
});
