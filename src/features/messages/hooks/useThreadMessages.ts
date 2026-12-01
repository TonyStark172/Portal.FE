"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useAppDispatch } from "@/core/hooks";
import type { RootState } from "@/core/store";
import type { ChatMessageDto, ChatMessagePage } from "@/shared/api/generated/portalApi";
import { useHubSignal } from "@/shared/realtime/hub";
import { messagesApi, useGetChatMessagePagesInfiniteQuery, type MessagesArg } from "../api";
import {
  addUnconfirmed,
  distinctMessages,
  hasMessage,
  isUnconfirmed,
  mergeLatest,
  putMessage,
  removeMessage,
  replaceRange,
  resetToLatest,
  resyncStart,
  type MessagePages,
} from "../lib/messagePages";
import { unconfirmedMessages, useOutboxVersion } from "../lib/outbox";
import { useUnexpired } from "./useUnexpired";

/**
 * How many pages of messages are read again at most after a lost connection, the latest one included. Each is one
 * request; a reader who went further back than this keeps what is loaded there as it was (see resync).
 */
const RESYNC_PAGES = 5;

/**
 * The answer of a read the thread makes itself (the latest page, one message, an older page), its cache entry held
 * until it comes. Unheld, an entry kept for no time can be dropped while the read is on its way (when the same read
 * just before it ends, or "Conversations" is invalidated), and the read comes back without its answer.
 */
async function readFresh<T>(request: { unwrap(): Promise<T>; unsubscribe(): void }): Promise<T> {
  try {
    return await request.unwrap();
  } finally {
    request.unsubscribe();
  }
}

/**
 * The messages a thread shows and everything that keeps them right.
 *
 * It shows either the latest messages (and older ones as they are read going back), or, after a jump to a message that
 * was not loaded, a window around that message that can be read on in both directions.
 *
 * Nothing loaded is read again as a whole. When the hub says a message is new or changed, only the latest page is read
 * and merged in (one request, however far back the reader has gone), and a changed message further back is read by
 * itself. What the reader does themselves is put in place from the server's answer. Only when signals may have been
 * missed (the hub's "Resync"), or when the hub says many messages changed or went at once (`many`: auto-deleted, deleted
 * together), are the loaded pages read again, a few at most, and put in place (see resync). Messages whose time has
 * come (auto-delete, see useUnexpired) are left out at that moment.
 *
 * Messages the reader sent that the server has not confirmed yet (see outbox) stay at the front of the latest messages,
 * whatever is read: should the latest messages be read afresh, they are put back.
 */
export function useThreadMessages(conversationId: number, latestMessageId: number | null | undefined) {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const [around, setAround] = useState<number | null>(null);
  const arg = useMemo<MessagesArg>(() => ({ conversationId, around }), [conversationId, around]);
  const query = useGetChatMessagePagesInfiniteQuery(arg);
  const { currentData, hasPreviousPage } = query;
  const loadedMessages = useMemo(() => distinctMessages(currentData?.pages), [currentData]);
  // Those whose time has come (auto-delete) leave at once, before the server deletes them.
  const messages = useUnexpired(loadedMessages);
  // The pages reach the latest message: new ones belong at their front.
  const atLatest = currentData !== undefined && !hasPreviousPage;

  // What the callbacks below read at the time they run, not at the time they were made.
  const state = useRef({ arg, atLatest, messages });
  useEffect(() => {
    state.current = { arg, atLatest, messages };
  });

  const update = useCallback(
    (target: MessagesArg, recipe: (data: MessagePages) => void) =>
      void dispatch(messagesApi.util.updateQueryData("getChatMessagePages", target, recipe)),
    [dispatch],
  );

  /** A message the server returned (sent, edited, reacted to, voted in…) takes its place. */
  const put = useCallback((message: ChatMessageDto) => update(state.current.arg, (data) => putMessage(data, message)), [update]);
  const remove = useCallback((id: number) => update(state.current.arg, (data) => removeMessage(data, id)), [update]);

  const readLatest = useCallback(
    (): Promise<ChatMessagePage> =>
      readFresh(dispatch(messagesApi.endpoints.readLatestChatMessages.initiate(conversationId, { forceRefetch: true }))),
    [dispatch, conversationId],
  );

  /** Shows the latest messages again, as they are now (after a window further back, or after writing from one). */
  const goToLatest = useCallback(async () => {
    const live: MessagesArg = { conversationId, around: null };
    setAround(null);
    // Nothing kept of the latest view (it was left long enough ago): it reads itself afresh.
    // (The store's own type does not carry the tags the generated API adds, which the selector's type asks for.)
    if (messagesApi.endpoints.getChatMessagePages.select(live)(store.getState() as never).data === undefined) return;
    try {
      const latest = await readLatest();
      // What the latest view had loaded before may be out of date by now: it starts over from the latest page.
      update(live, (data) => resetToLatest(data, latest));
    } catch {
      // The view reads it itself, and says so if it cannot.
    }
  }, [conversationId, readLatest, update, store]);

  /** Reads one message again, wherever it is among the loaded ones; gone for the reader, it is taken out. */
  const refreshMessage = useCallback(
    async (id: number) => {
      try {
        put(await readFresh(dispatch(messagesApi.endpoints.readChatMessage.initiate(id, { forceRefetch: true }))));
      } catch (failure) {
        if ((failure as { status?: number }).status === 404) remove(id);
      }
    },
    [dispatch, put, remove],
  );

  // One read of the latest page at a time; a request that comes meanwhile runs once more after it.
  const syncing = useRef<{ again: boolean } | null>(null);
  /** Brings the view up to date with the latest page. Does nothing in a window further back, which new messages are not part of. */
  const syncLatest = useCallback(async (): Promise<ChatMessagePage | null> => {
    if (!state.current.atLatest) return null;
    if (syncing.current) {
      syncing.current.again = true;
      return null;
    }
    syncing.current = { again: false };
    let latest: ChatMessagePage | null = null;
    try {
      do {
        syncing.current.again = false;
        latest = await readLatest();
        const { arg: target, atLatest: still } = state.current;
        if (!still) break;
        const merge: { outcome: "merged" | "gap" } = { outcome: "merged" };
        const page = latest;
        update(target, (data) => {
          merge.outcome = mergeLatest(data, page);
        });
        // More came in than a page holds: the latest view starts over; a window further back gives way to it.
        if (merge.outcome === "gap") {
          if (target.around === null) update(target, (data) => resetToLatest(data, page));
          else void goToLatest();
        }
      } while (syncing.current.again);
    } catch {
      // A later signal, or the reader, tries again.
    } finally {
      syncing.current = null;
    }
    return latest;
  }, [readLatest, update, goToLatest]);

  // One resync at a time, as for the latest page; one that comes meanwhile runs once more after it.
  const resyncing = useRef<{ again: boolean } | null>(null);
  /**
   * After signals may have been missed (the connection or the page came back): the latest page is merged as usual, then
   * the older loaded messages are read again, a page at a time from where the latest page ends, by the same cursors the
   * pages were read with, and put in place (replaced, taken out when gone); the view never empties. At most
   * RESYNC_PAGES pages are read, the newest of the latest messages, or those around the message a window was opened
   * at; what is loaded further back stays as it was until the reader opens the conversation again.
   */
  const resync = useCallback(async (): Promise<void> => {
    if (resyncing.current) {
      resyncing.current.again = true;
      return;
    }
    resyncing.current = { again: false };
    try {
      do {
        resyncing.current.again = false;
        const target = state.current.arg;
        const latest = await syncLatest();
        if (state.current.arg !== target) break;
        await readLoadedAgain(target, latest);
      } while (resyncing.current.again);
    } catch {
      // A later signal, or the reader, tries again.
    } finally {
      resyncing.current = null;
    }

    async function readLoadedAgain(target: MessagesArg, latest: ChatMessagePage | null): Promise<void> {
      const loaded = () => messagesApi.endpoints.getChatMessagePages.select(target)(store.getState() as never).data as MessagePages | undefined;
      const data = loaded();
      if (!data || data.pages.length === 0) return;
      // The latest page is the whole conversation: anything loaded older than it is gone.
      if (latest !== null && latest.nextBefore == null) {
        const oldest = latest.items.at(-1)?.id;
        if (oldest !== undefined) update(target, (pages) => replaceRange(pages, [], null, oldest));
        return;
      }
      // On from where the latest page just merged ends; without one (a window further back, or the latest page being
      // read already), from the top of what is to be read again.
      let cursor = latest !== null ? latest.nextBefore : resyncStart(data, RESYNC_PAGES);
      const budget = latest !== null ? RESYNC_PAGES - 1 : RESYNC_PAGES;
      for (let read = 0; read < budget && cursor !== null; read++) {
        // Below the oldest loaded message nothing is to be read again.
        const floor = loaded()?.pages.at(-1)?.nextBefore ?? null;
        if (floor !== null && cursor <= floor) break;
        const before = cursor;
        const page = await readFresh(
          dispatch(messagesApi.endpoints.readOlderChatMessages.initiate({ conversationId: target.conversationId, before }, { forceRefetch: true })),
        );
        if (state.current.arg !== target) return;
        update(target, (pages) => replaceRange(pages, page.items, page.nextBefore ?? null, before));
        cursor = page.nextBefore ?? null;
      }
    }
  }, [syncLatest, update, dispatch, store]);

  /** After something that changed a message and may have added one (a pin adds a line): both are read. */
  const refreshAfterChange = useCallback(
    async (messageId: number) => {
      const latest = await syncLatest();
      const covered = latest?.items.some((item) => item.id === messageId) ?? false;
      if (!covered && state.current.messages.some((message) => message.id === messageId)) await refreshMessage(messageId);
    },
    [syncLatest, refreshMessage],
  );

  useHubSignal((signal) => {
    // The connection came back, or the page did: signals may have been missed, about any loaded message.
    if (signal.kind === "Resync") return void resync();
    if (signal.kind === "Messages" && signal.conversationId == null) return void syncLatest();
    if (signal.kind !== "Messages" || signal.conversationId !== conversationId) return;
    // Many messages changed or went at once (auto-deleted, deleted together): the loaded ones are read again.
    if (signal.many) return void resync();
    // Without a message, nothing in the messages changed (someone read them, a setting).
    if (signal.messageId != null) void refreshAfterChange(signal.messageId);
  });

  // Unconfirmed messages missing from the latest messages (read afresh, or not kept when the message was sent) go back.
  const outboxVersion = useOutboxVersion();
  useEffect(() => {
    if (!atLatest || around !== null || !currentData) return;
    const present = new Set(messages.map((message) => message.clientMessageId).filter(Boolean));
    const missing = unconfirmedMessages(conversationId).filter((message) => !present.has(message.clientMessageId));
    if (missing.length > 0) update(arg, (data) => missing.forEach((message) => addUnconfirmed(data, message)));
  }, [outboxVersion, atLatest, around, currentData, messages, conversationId, update, arg]);

  // Without the hub (or a signal lost): the conversation's details, read again every minute, say what its latest message is.
  const newestId = messages.find((message) => !isUnconfirmed(message))?.id ?? null;
  useEffect(() => {
    if (!atLatest || latestMessageId == null || (newestId !== null && latestMessageId <= newestId)) return;
    // A moment later: the signal for the same message usually gets there first, and then there is nothing left to read.
    const timer = setTimeout(() => void syncLatest(), 300);
    return () => clearTimeout(timer);
  }, [atLatest, latestMessageId, newestId, syncLatest]);

  return {
    messages,
    /** The message a window is around, or null when the view is of the latest messages. */
    around,
    atLatest,
    isLoading: currentData === undefined && !query.isError,
    isError: query.isError && currentData === undefined,
    retry: query.refetch,
    older: {
      hasNextPage: query.hasNextPage,
      isFetchingNextPage: query.isFetchingNextPage,
      isFetchNextPageError: query.isFetchNextPageError,
      fetchNextPage: query.fetchNextPage,
    },
    newer: {
      hasNextPage: query.hasPreviousPage,
      isFetchingNextPage: query.isFetchingPreviousPage,
      isFetchNextPageError: query.isFetchPreviousPageError,
      fetchNextPage: query.fetchPreviousPage,
    },
    /** Shows the window around a message that is not among the loaded ones. */
    showAround: setAround,
    goToLatest,
    put,
    remove,
    refreshMessage,
    refreshAfterChange,
    isLoaded: (id: number) => (currentData ? hasMessage(currentData, id) : false),
  };
}
