import type { ChatMentionDto } from "@/shared/api/generated/portalApi";
import { validMentions } from "./mentions";

/**
 * The unsent text of each conversation, kept for the tab (sessionStorage) so opening another conversation, or reloading,
 * does not lose it. The key holds the user too, so someone else signing in on the same tab never sees it. Storage can
 * be unavailable or full: a draft is only a convenience, so failures are ignored.
 *
 * The mentions written in it are kept beside the text, under a key of their own, so a draft saved before there were
 * mentions (the text alone) reads as it was.
 */
const key = (userId: number, conversationId: number) => `portal.chatDraft.${userId}.${conversationId}`;
const mentionsKey = (userId: number, conversationId: number) => `portal.chatDraftMentions.${userId}.${conversationId}`;

export function readDraft(userId: number, conversationId: number): string {
  try {
    return sessionStorage.getItem(key(userId, conversationId)) ?? "";
  } catch {
    return "";
  }
}

/** The draft's text with its mentions (only those that still fit the text; none for a draft saved without them). */
export function readDraftWithMentions(userId: number, conversationId: number): { text: string; mentions: ChatMentionDto[] } {
  const text = readDraft(userId, conversationId);
  if (!text) return { text, mentions: [] };
  try {
    const saved = JSON.parse(sessionStorage.getItem(mentionsKey(userId, conversationId)) ?? "[]") as unknown;
    return { text, mentions: Array.isArray(saved) ? validMentions(text, saved as ChatMentionDto[]) : [] };
  } catch {
    return { text, mentions: [] };
  }
}

/** An empty or blank text removes the saved draft (its mentions with it). */
export function saveDraft(userId: number, conversationId: number, text: string, mentions: readonly ChatMentionDto[] = []): void {
  try {
    if (text.trim()) sessionStorage.setItem(key(userId, conversationId), text);
    else sessionStorage.removeItem(key(userId, conversationId));
    if (text.trim() && mentions.length > 0) sessionStorage.setItem(mentionsKey(userId, conversationId), JSON.stringify(mentions));
    else sessionStorage.removeItem(mentionsKey(userId, conversationId));
  } catch {
    // Unavailable or full: the draft just isn't kept.
  }
}
