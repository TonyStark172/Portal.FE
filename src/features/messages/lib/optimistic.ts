import type { ChatPollDto, ChatReactionDto, ConversationDto } from "@/shared/api/generated/portalApi";
import { pollIsOver } from "./pollTime";

/**
 * A message's reactions once the current user's is `emoji` (null: none), as the server will have them, so a click shows
 * at once. One emoji per person: they leave every group (a group left empty goes) and join the emoji's group at its
 * end, or a new group at the end. The server orders groups by their first reaction and people by when they reacted,
 * and a reaction chosen again counts as new.
 */
export function withMyReaction(reactions: ChatReactionDto[], myId: number, emoji: string | null): ChatReactionDto[] {
  const others = reactions
    .map((reaction) => ({ ...reaction, userIds: reaction.userIds.filter((id) => id !== myId) }))
    .filter((reaction) => reaction.userIds.length > 0);
  if (emoji === null) return others;
  const group = others.find((reaction) => reaction.emoji === emoji);
  return group
    ? others.map((reaction) => (reaction === group ? { ...reaction, userIds: [...reaction.userIds, myId] } : reaction))
    : [...others, { emoji, userIds: [myId] }];
}

/**
 * A poll once the current user's choice is `optionIds`, as the server will have it: they stay where they still vote
 * (in their place), go where they no longer do, and come last where they newly do. A choice the server would refuse
 * (the poll is over, more than one option in a single-choice poll, an option it does not have) changes nothing.
 */
export function withMyVotes(poll: ChatPollDto, myId: number, optionIds: number[], now: number): ChatPollDto {
  if (pollIsOver(poll, now)) return poll;
  if (!poll.allowsMultipleChoices && optionIds.length > 1) return poll;
  if (optionIds.some((id) => !poll.options.some((option) => option.id === id))) return poll;
  return {
    ...poll,
    options: poll.options.map((option) => {
      const chosen = optionIds.includes(option.id);
      const voted = option.voterIds.includes(myId);
      if (chosen === voted) return option;
      return { ...option, voterIds: chosen ? [...option.voterIds, myId] : option.voterIds.filter((id) => id !== myId) };
    }),
  };
}

/**
 * A conversation once the others' reactions to the current user's messages `messageIds` are seen, as the server will
 * have it: those messages leave its list of messages with new reactions, and its count goes down by as many.
 */
export function withReactionsSeen(conversation: ConversationDto, messageIds: number[]): ConversationDto {
  const left = conversation.unreadReactionMessageIds.filter((id) => !messageIds.includes(id));
  const seen = conversation.unreadReactionMessageIds.length - left.length;
  if (seen === 0) return conversation;
  return {
    ...conversation,
    unreadReactionMessageIds: left,
    unreadReactionCount: Math.max(0, conversation.unreadReactionCount - seen),
  };
}

/**
 * A conversation once the current user has read it up to `upToMessageId`, as the server will have it, `newlyRead` being
 * how many of the unread messages that takes in (those loaded). Never backwards: an older point changes nothing.
 */
export function withReadUpTo(conversation: ConversationDto, upToMessageId: number, newlyRead: number): ConversationDto {
  if (upToMessageId <= conversation.lastReadMessageId) return conversation;
  return {
    ...conversation,
    lastReadMessageId: upToMessageId,
    unreadCount: Math.max(0, conversation.unreadCount - newlyRead),
  };
}
