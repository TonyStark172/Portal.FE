/**
 * Which pin the bar is about, as on Telegram: of the pins (their ids, newest message first), the one at `messageId` or
 * the nearest above it (the message at the bottom of the view), else the oldest. Its index in `pinnedIds`; -1 for none.
 */
export function pinIndexAt(pinnedIds: readonly number[], messageId: number): number {
  if (pinnedIds.length === 0) return -1;
  const index = pinnedIds.findIndex((id) => id <= messageId);
  return index === -1 ? pinnedIds.length - 1 : index;
}

/**
 * The pinned bar of a conversation hidden by someone who may not unpin (Telegram's "Hide pinned messages"): kept in the
 * browser (localStorage, for each user and conversation) with the pins there were at that moment, and over as soon as
 * they change, so a new pin (or one taken off) brings the bar back. The key holds the user too, so someone else signing
 * in on the same browser never finds it hidden. Storage can be unavailable or full: hiding is only a convenience, so
 * failures are ignored (the bar simply shows).
 */
const key = (userId: number, conversationId: number) => `portal.pinnedBarHidden.${userId}.${conversationId}`;

/** What is kept when the bar is hidden: the newest pin then, and every pin then (their ids, in order). */
type Hidden = { newestId: number; signature: string };

/** The pins of a conversation, whatever order they are listed in, as one string. */
export function pinnedSignature(pinnedIds: readonly number[]): string {
  return [...pinnedIds].sort((a, b) => a - b).join(",");
}

function read(userId: number, conversationId: number): Hidden | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key(userId, conversationId)) ?? "null") as Partial<Hidden> | null;
    return saved && typeof saved.newestId === "number" && typeof saved.signature === "string"
      ? { newestId: saved.newestId, signature: saved.signature }
      : null;
  } catch {
    return null;
  }
}

/** Hides the bar while the conversation's pins stay `pinnedIds`; nothing pinned, nothing to hide. */
export function hidePinnedBar(userId: number, conversationId: number, pinnedIds: readonly number[]): void {
  if (pinnedIds.length === 0) return;
  try {
    const hidden: Hidden = { newestId: Math.max(...pinnedIds), signature: pinnedSignature(pinnedIds) };
    localStorage.setItem(key(userId, conversationId), JSON.stringify(hidden));
  } catch {
    // Unavailable or full: the bar just stays.
  }
}

/** Whether the reader hid the bar while the pins were the ones there are now. */
export function isPinnedBarHidden(userId: number, conversationId: number, pinnedIds: readonly number[]): boolean {
  if (pinnedIds.length === 0) return false;
  const hidden = read(userId, conversationId);
  return hidden !== null && hidden.newestId === Math.max(...pinnedIds) && hidden.signature === pinnedSignature(pinnedIds);
}

/**
 * Forgets the bar was hidden once the pins are no longer the ones it was hidden with (as Telegram does on any change),
 * so going back to those pins later (one pinned, then unpinned again) still shows it.
 */
export function forgetStalePinnedBarHide(userId: number, conversationId: number, pinnedIds: readonly number[]): void {
  if (read(userId, conversationId) === null || isPinnedBarHidden(userId, conversationId, pinnedIds)) return;
  try {
    localStorage.removeItem(key(userId, conversationId));
  } catch {
    // Unavailable: nothing was kept either.
  }
}
