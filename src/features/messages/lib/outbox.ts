import { useSyncExternalStore } from "react";
import type { AppDispatch } from "@/core/store";
import { portalApi, type ChatAttachmentDto, type ChatMentionDto, type ChatMessageDto, type SendChatMessageCommand } from "@/shared/api/generated/portalApi";
import { messagesApi, type MessagesArg } from "../api";
import { addUnconfirmed, markFailed, newestLoadedId, putMessage, removeMessage, type MessagePages, type UnconfirmedMessage } from "./messagePages";

/**
 * The messages the current user sent that the server has not confirmed yet, as on Telegram: each shows in the thread at
 * once (with a temporary, negative id that never goes to the server), is sent in its turn, and is replaced by the
 * server's copy when it answers; refused, it stays where it is, marked, to be sent again or thrown away.
 *
 * Every message carries a clientMessageId the composer makes up. The server keeps the first message it got with one, so
 * sending one again (a retry, or a request whose answer was lost) never makes a second.
 *
 * Each conversation sends its messages one after the other, in the order they were written: the next one waits for the
 * one before it to be answered, whether that worked or not. One queue for the page, so switching conversations does
 * not stop what was on its way.
 *
 * Like on Telegram, an unconfirmed message keeps the place it was written in (see UnconfirmedMessage): one refused stays
 * there while the conversation goes on, and goes last only when it is sent again, as if written anew.
 */
export type OutboxStatus = "sending" | "failed";

type Entry = {
  status: OutboxStatus;
  /** The message as the thread shows it while it is unconfirmed, with its place. */
  message: UnconfirmedMessage;
  command: SendChatMessageCommand;
};

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const queues = new Map<number, Promise<void>>();
let lastTemporaryId = 0;
let version = 0;

function changed(): void {
  version++;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the message with this clientMessageId is still on its way or was refused; null once it is not unconfirmed. */
export function outboxStatus(clientMessageId: string | null | undefined): OutboxStatus | null {
  return (clientMessageId && entries.get(clientMessageId)?.status) || null;
}

/** outboxStatus, kept current. */
export function useOutboxStatus(clientMessageId: string | null | undefined): OutboxStatus | null {
  return useSyncExternalStore(subscribe, () => outboxStatus(clientMessageId), () => null);
}

/** The unconfirmed messages of a conversation, oldest first. */
export function unconfirmedMessages(conversationId: number): ChatMessageDto[] {
  return [...entries.values()].filter((entry) => entry.message.conversationId === conversationId).map((entry) => entry.message);
}

/** A number that changes whenever any message's place in the outbox does, kept current. */
export function useOutboxVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => 0);
}

const LIVE = (conversationId: number): MessagesArg => ({ conversationId, around: null });

/**
 * The newest message the server has among the latest messages of a conversation kept: null when there is none, undefined
 * when they are not kept (the place is then taken when the message is put back in them, see addUnconfirmed).
 */
function newestLive(dispatch: AppDispatch, conversationId: number): number | null | undefined {
  return dispatch((_, getState) => {
    const data = messagesApi.endpoints.getChatMessagePages.select(LIVE(conversationId))(getState() as never).data;
    return data ? newestLoadedId(data) : undefined;
  });
}

/** Changes the latest messages of a conversation as kept (nothing when they are not kept: they are read afresh then). */
function updateLive(dispatch: AppDispatch, conversationId: number, recipe: (data: MessagePages) => void): void {
  dispatch(messagesApi.util.updateQueryData("getChatMessagePages", LIVE(conversationId), recipe));
}

function enqueue(conversationId: number, job: () => Promise<void>): void {
  const queue = (queues.get(conversationId) ?? Promise.resolve()).then(job);
  queues.set(conversationId, queue);
  // The last one out lets go of the queue.
  void queue.finally(() => {
    if (queues.get(conversationId) === queue) queues.delete(conversationId);
  });
}

/** Sends the message with this clientMessageId in its conversation's turn. */
function deliver(dispatch: AppDispatch, clientMessageId: string): void {
  const entry = entries.get(clientMessageId);
  if (!entry) return;
  const { conversationId } = entry.message;
  enqueue(conversationId, async () => {
    // Thrown away while it waited.
    const current = entries.get(clientMessageId);
    if (!current) return;
    try {
      const message = await dispatch(
        portalApi.endpoints.sendChatMessage.initiate({ id: conversationId, sendChatMessageCommand: current.command }, { track: false }),
      ).unwrap();
      // Its row stays marked as unconfirmed until the server's copy has replaced it.
      updateLive(dispatch, conversationId, (data) => putMessage(data, message));
      const written = entries.get(clientMessageId)?.message ?? current.message;
      entries.delete(clientMessageId);
      // Those written after it go after its server copy, whatever came in meanwhile.
      for (const [key, other] of entries) {
        const after = other.message.afterId ?? -Infinity;
        if (other.message.conversationId === conversationId && other.message.id < written.id && after < message.id) {
          entries.set(key, { ...other, message: { ...other.message, afterId: message.id } });
        }
      }
    } catch {
      // Thrown away meanwhile: nothing is left to mark.
      if (!entries.has(clientMessageId)) return;
      entries.set(clientMessageId, { ...current, status: "failed", message: { ...current.message, failed: true } });
      updateLive(dispatch, conversationId, (data) => markFailed(data, current.message.id));
    }
    changed();
  });
}

export type Outgoing = {
  conversationId: number;
  senderId: number | null;
  content: string;
  replyTo: ChatMessageDto | null;
  /** Files uploaded already. */
  attachments: ChatAttachmentDto[];
  /** Who it mentions (ranges of `content`); none when not given. */
  mentions?: ChatMentionDto[];
};

/**
 * Shows a message in its conversation at once and sends it in its turn. Returns the message as shown (temporary id,
 * the clientMessageId it is sent with).
 */
export function sendMessage(dispatch: AppDispatch, outgoing: Outgoing): ChatMessageDto {
  const clientMessageId = crypto.randomUUID();
  const { replyTo } = outgoing;
  const message: UnconfirmedMessage = {
    id: --lastTemporaryId,
    conversationId: outgoing.conversationId,
    kind: "Text",
    senderId: outgoing.senderId,
    content: outgoing.content,
    sentAt: new Date().toISOString(),
    editedAt: null,
    isRecalled: false,
    recalledById: null,
    isForwarded: false,
    // The server stamps the expiry when it takes the message; its copy replaces this one.
    expiresAt: null,
    replyRemoved: false,
    pinnedAt: null,
    pinnedById: null,
    replyTo: replyTo
      ? { id: replyTo.id, senderId: replyTo.senderId, content: replyTo.content, isRecalled: replyTo.isRecalled, attachmentKinds: replyTo.attachments.map((a) => a.kind), isHidden: false }
      : null,
    attachments: outgoing.attachments,
    reactions: [],
    systemEvent: null,
    eventNames: [],
    poll: null,
    mentions: outgoing.mentions ?? [],
    clientMessageId,
    afterId: newestLive(dispatch, outgoing.conversationId),
  };
  entries.set(clientMessageId, {
    status: "sending",
    message,
    command: {
      content: outgoing.content,
      replyToId: replyTo?.id ?? null,
      attachmentIds: outgoing.attachments.map((attachment) => attachment.id),
      mentions: outgoing.mentions ?? [],
      clientMessageId,
    },
  });
  updateLive(dispatch, outgoing.conversationId, (data) => addUnconfirmed(data, message));
  changed();
  deliver(dispatch, clientMessageId);
  return message;
}

/**
 * Sends a refused message again, with the same clientMessageId (the server makes it once, however often it is sent). It
 * is written anew: it leaves its place and goes last, after the newest message there is now.
 */
export function retryMessage(dispatch: AppDispatch, clientMessageId: string): void {
  const entry = entries.get(clientMessageId);
  if (!entry || entry.status !== "failed") return;
  const { conversationId } = entry.message;
  const message: UnconfirmedMessage = {
    ...entry.message,
    id: --lastTemporaryId,
    sentAt: new Date().toISOString(),
    afterId: newestLive(dispatch, conversationId),
    failed: false,
  };
  entries.set(clientMessageId, { ...entry, status: "sending", message });
  updateLive(dispatch, conversationId, (data) => {
    removeMessage(data, entry.message.id);
    addUnconfirmed(data, message);
  });
  changed();
  deliver(dispatch, clientMessageId);
}

/** Throws a refused message away: it leaves the thread and is never sent. */
export function discardMessage(dispatch: AppDispatch, clientMessageId: string): void {
  const entry = entries.get(clientMessageId);
  if (!entry || entry.status !== "failed") return;
  entries.delete(clientMessageId);
  updateLive(dispatch, entry.message.conversationId, (data) => removeMessage(data, entry.message.id));
  changed();
}

/** Forgets everything (between tests). */
export function resetOutbox(): void {
  entries.clear();
  queues.clear();
  changed();
}
