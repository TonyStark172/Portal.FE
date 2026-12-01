import type { ConversationDto } from "@/shared/api/generated/portalApi";

/**
 * A conversation once the reader has seen the messages `messageIds` that mention them (or everyone, or answer one of
 * theirs), as the server will have it: those leave its list of unseen mentions and its count goes down by as many.
 * Unchanged when none of them was listed.
 */
export function withMentionsSeen(conversation: ConversationDto, messageIds: number[]): ConversationDto {
  const left = conversation.unreadMentionMessageIds.filter((id) => !messageIds.includes(id));
  const seen = conversation.unreadMentionMessageIds.length - left.length;
  if (seen === 0) return conversation;
  return {
    ...conversation,
    unreadMentionMessageIds: left,
    unreadMentionCount: Math.max(0, conversation.unreadMentionCount - seen),
  };
}

/**
 * Whether a conversation counts beside "Messages" in the menu (getUnreadConversationCount): it has unread messages and
 * is not muted, or is muted but some of them mention the reader (Telegram leaves a muted chat out of its unread count
 * unless it has unread mentions).
 */
export function countsAsUnread(conversation: Pick<ConversationDto, "unreadCount" | "isMuted" | "unreadMentionCount">): boolean {
  return conversation.unreadCount > 0 && (!conversation.isMuted || conversation.unreadMentionCount > 0);
}
