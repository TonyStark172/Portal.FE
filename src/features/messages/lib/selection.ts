import type { ChatMessageDto } from "@/shared/api/generated/portalApi";
import { isUnconfirmed } from "./messagePages";

/**
 * Selecting messages, as Telegram's (see docs/research/tweb-multi-select-messages.md): a set of message ids, each with
 * whether it was recalled when it was picked, so one recalled meanwhile (by its writer, by a moderator) leaves the set.
 */
export type Selection = ReadonlyMap<number, boolean>;

/** Nothing selected: not selecting. */
export const NO_SELECTION: Selection = new Map();

/** How many messages can be selected at once: the batch endpoints' limit. */
export const MAX_SELECTED = 100;

/** Whether a message can be selected: not a line about the group, nor one still on its way or refused (no id yet). */
export const isSelectable = (message: ChatMessageDto) => message.kind !== "System" && !isUnconfirmed(message);

/**
 * The selection without what is gone: messages no longer loaded, no longer selectable, or recalled since they were
 * picked. The same object when nothing is.
 */
export function pruneSelection(selection: Selection, messages: ChatMessageDto[]): Selection {
  if (selection.size === 0) return selection;
  const byId = new Map(messages.map((message) => [message.id, message]));
  let next: Map<number, boolean> | null = null;
  for (const [id, wasRecalled] of selection) {
    const message = byId.get(id);
    const keep = message !== undefined && isSelectable(message) && (wasRecalled || !message.isRecalled);
    if (!keep) {
      next ??= new Map(selection);
      next.delete(id);
    }
  }
  return next ?? selection;
}

/**
 * Adds `picked` (the newest first, as the thread lists them) to the selection, up to MAX_SELECTED; `capped` says whether
 * some were left out for it.
 */
export function addToSelection(selection: Selection, picked: ChatMessageDto[]): { next: Selection; capped: boolean } {
  const next = new Map(selection);
  let capped = false;
  for (const message of picked) {
    if (next.has(message.id) || !isSelectable(message)) continue;
    if (next.size >= MAX_SELECTED) {
      capped = true;
      break;
    }
    next.set(message.id, message.isRecalled);
  }
  return { next, capped };
}

/**
 * The selectable messages from `from` to `to` (ids), both included, in the thread's order (`messages`, the newest
 * first): a Shift+click's range. Empty when either is not loaded.
 */
export function rangeOf(messages: ChatMessageDto[], from: number, to: number): ChatMessageDto[] {
  const a = messages.findIndex((message) => message.id === from);
  const b = messages.findIndex((message) => message.id === to);
  if (a < 0 || b < 0) return [];
  return messages.slice(Math.min(a, b), Math.max(a, b) + 1).filter(isSelectable);
}

/**
 * A drag from `from` over to `to` (ids), as Telegram's: every selectable message from one to the other, both included,
 * selected (`select`) or not. Taken from where the drag began outward, so the cap keeps those nearest to it; `capped`
 * says whether some were left out for it. The same object when nothing changes.
 */
export function dragSelection(
  selection: Selection,
  messages: ChatMessageDto[],
  from: number,
  to: number,
  select: boolean,
): { next: Selection; capped: boolean } {
  const range = rangeOf(messages, from, to);
  // rangeOf goes in the thread's order (the newest first): turned round when the drag began on the newer end.
  if (range.length > 0 && range[0].id !== from) range.reverse();
  if (select) {
    if (range.every((message) => selection.has(message.id))) return { next: selection, capped: false };
    return addToSelection(selection, range);
  }
  if (!range.some((message) => selection.has(message.id))) return { next: selection, capped: false };
  const next = new Map(selection);
  for (const message of range) next.delete(message.id);
  return { next, capped: false };
}

/** Why the selected messages cannot be forwarded together (a locale key), or null when they can. */
export function forwardBlock(messages: ChatMessageDto[]): string | null {
  if (messages.some((message) => message.kind === "System")) return "messages.select.forwardBlockedSystem";
  if (messages.some((message) => message.isRecalled)) return "messages.select.forwardBlockedRecalled";
  if (messages.some((message) => message.kind === "Poll")) return "messages.select.forwardBlockedPoll";
  return null;
}

/** The texts of the selected messages that have any, the oldest first, one paragraph each: what "Copy" puts. */
export function selectedTexts(messages: ChatMessageDto[]): string {
  return [...messages]
    .sort((a, b) => a.id - b.id)
    .filter((message) => !message.isRecalled && message.content.trim())
    .map((message) => message.content)
    .join("\n\n");
}

/** A message as recalling it leaves it: no content, files, reactions, poll or pin; who recalled it kept. */
export function asRecalled(message: ChatMessageDto, byId: number | undefined): ChatMessageDto {
  return {
    ...message,
    isRecalled: true,
    recalledById: byId ?? message.recalledById,
    content: "",
    attachments: [],
    reactions: [],
    poll: null,
    mentions: [],
    pinnedAt: null,
    pinnedById: null,
  };
}
