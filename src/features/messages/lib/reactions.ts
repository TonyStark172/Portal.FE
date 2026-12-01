import type { ChatMessageDto, ChatReactionDto, ConversationMemberDto } from "@/shared/api/generated/portalApi";

/** What the round button beside a message under the pointer reacts with, as Telegram's quick reaction. */
export const QUICK_REACTION = "❤️";

/** The reactions offered first in a message's menu until the reader has favourites of their own (Telegram's top ones). */
export const DEFAULT_TOP_REACTIONS = ["👍", "❤️", "😆", "😮", "😢", "😡", "🙏"];

/** After the top ones, the strip scrolls on through these; the rest are in the full picker. */
const MORE_REACTIONS = ["🔥", "🎉", "👏", "😁", "🤔", "💯", "👌", "😍", "🤝", "😭"];

/** How many reactions of the strip are in full view; the next one peeks. */
export const STRIP_SIZE = 7;

const USAGE_KEY = "portal_reaction_usage";

function readUsage(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(USAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** Counts one more reaction the reader chose: their most used ones lead the strip. */
export function countReactionUse(emoji: string) {
  try {
    const usage = readUsage();
    usage[emoji] = (Number(usage[emoji]) || 0) + 1;
    localStorage.setItem(USAGE_KEY, JSON.stringify(usage));
  } catch {
    // Without storage the defaults lead.
  }
}

/**
 * The reactions of a message's strip, in order: the reader's most used first (as Telegram's "top reactions"), then the
 * defaults, then a few more to scroll to; the reader's current one, if none of those, leads.
 */
export function stripReactions(myReaction: string | null): string[] {
  const usage = readUsage();
  const used = Object.keys(usage)
    .filter((emoji) => Number(usage[emoji]) > 0)
    .sort((a, b) => Number(usage[b]) - Number(usage[a]));
  const all = [...new Set([...used.slice(0, STRIP_SIZE), ...DEFAULT_TOP_REACTIONS, ...MORE_REACTIONS])];
  return myReaction && !all.includes(myReaction) ? [myReaction, ...all] : all;
}

/** The chips in Telegram's order: the most chosen first, then the one chosen first (the server's order). */
export const chipOrder = (reactions: ChatReactionDto[]): ChatReactionDto[] =>
  reactions.map((reaction, index) => ({ reaction, index }))
    .sort((a, b) => b.reaction.userIds.length - a.reaction.userIds.length || a.index - b.index)
    .map(({ reaction }) => reaction);

/** How many people reacted to a message (one reaction each). */
export const reactionTotal = (reactions: ChatReactionDto[]) => reactions.reduce((sum, reaction) => sum + reaction.userIds.length, 0);

/** As Telegram: the chips show faces while fewer than four people reacted in all, else counts. */
export const MAX_FACES = 3;
export const showsFaces = (reactions: ChatReactionDto[]) => reactionTotal(reactions) <= MAX_FACES;

/**
 * The different emojis a message can carry, as Telegram's `reactions_uniq_max` (the server's
 * ConversationRules.MaxDistinctReactions): once it has this many, more people can join those already on it, but no new one.
 */
export const MAX_DISTINCT_REACTIONS = 11;

/**
 * What the reader can still react to a message with: null while any emoji will do, else (the message carries the most
 * kinds) only those on it, in the chips' order. A kind only the reader chose does not count: they can swap it for any.
 */
export function reactionsLeft(message: Pick<ChatMessageDto, "reactions">, myId: number | undefined): string[] | null {
  const kinds = message.reactions.filter((reaction) => reaction.userIds.some((id) => id !== myId));
  return kinds.length < MAX_DISTINCT_REACTIONS ? null : chipOrder(message.reactions).map((reaction) => reaction.emoji);
}

/** How many names a chip's tooltip gives before "and N others": the full list has them all. */
export const NAMED = 10;

/** The reader's reaction to a message, or null. */
export const myReactionOf = (message: Pick<ChatMessageDto, "reactions">, myId: number | undefined): string | null =>
  myId === undefined ? null : message.reactions.find((reaction) => reaction.userIds.includes(myId))?.emoji ?? null;

/**
 * The others who have read a message (how far they read reaches it), not its writer: who "seen" lists. `members` are the
 * others of the conversation, so the reader is never among them.
 */
export const readersOf = (message: Pick<ChatMessageDto, "id" | "senderId">, members: ConversationMemberDto[]) =>
  members.filter((member) => member.userId !== message.senderId && member.lastReadMessageId >= message.id);
