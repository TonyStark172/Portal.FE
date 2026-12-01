"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Modal, Skeleton, Tabs, toast } from "@heroui/react";
import { Comment, Globe, PlayFill } from "@gravity-ui/icons";
import { FileFormatIcon, formatFileSize } from "@/features/posts/components/AttachmentList";
import { useLoadMore } from "@/features/posts/hooks/useLoadMore";
import { useAppDispatch } from "@/core/hooks";
import {
  useGetSharedChatContentCountsQuery,
  type ChatAttachmentDto,
  type ConversationDto,
  type SharedChatContentKind,
  type SharedChatItemDto,
  type SharedChatItemPage,
} from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { useHubSignal } from "@/shared/realtime/hub";
import { skipToken } from "@reduxjs/toolkit/query";
import { messagesApi, useGetChatMediaUrlQuery, useGetSharedChatContentPagesInfiniteQuery } from "../api";
import { useSeen } from "../hooks/useChatImage";
import { useScrollAnchor } from "../hooks/useScrollAnchor";
import { applyLatestSharedPage, filledSharedTabs, SHARED_TABS, sharedCount, type SharedTab } from "../lib/sharedPages";
import { listTime } from "../lib/messageTime";
import { memberName } from "../lib/messageText";
import { useChatThumbnail, useDownloadChatAttachment } from "../hooks/useChatMedia";
import { ChatThumbnailImage } from "./ChatAttachments";
import { PanelFrame } from "./ConversationSidePanels";
import { MediaGalleryProvider, mediaKey, useGalleryThumbnail, useMediaGallery, type MediaItem } from "./MediaGallery";

export type { SharedTab };

const KINDS: Record<SharedTab, { kind: SharedChatContentKind; label: string; empty: string }> = {
  media: { kind: "Media", label: "messages.sharedMedia", empty: "messages.noSharedMedia" },
  files: { kind: "Files", label: "messages.sharedFiles", empty: "messages.noSharedFiles" },
  links: { kind: "Links", label: "messages.sharedLinks", empty: "messages.noSharedLinks" },
};
const TABS = SHARED_TABS.map((id) => ({ id, ...KINDS[id] }));

/** The items of the pages read so far, each once (a page read again may overlap the next). */
function distinctItems(pages: SharedChatItemPage[] | undefined): SharedChatItemDto[] {
  const seen = new Set<string>();
  const items: SharedChatItemDto[] = [];
  for (const item of (pages ?? []).flatMap((page) => page.items)) {
    const key = `${item.messageId}:${item.attachment?.id ?? item.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}

/** The site of a link ("example.com"), or the link itself when it cannot be read as one. */
function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * What was shared in a conversation, as on Messenger: photos and videos in a grid, files and links in lists, newest
 * first and more on the way down; each one can be shown where it was sent in the conversation.
 *
 * As on Telegram each tab says how many it holds ("Ảnh/video 12"), and a kind with none has no tab: the panel shows the
 * first tab that has something when the one asked for has nothing (and tells `onTab`). The counts are read with the
 * conversation's details, so a message that comes changes them. While they are on their way, and when nothing was
 * shared at all, the three tabs are shown as they were before there were counts.
 */
export function SharedContentPanel({ conversation, myId, tab, onTab, onJumpTo, onBack, onClose }: {
  conversation: ConversationDto;
  myId: number | undefined;
  tab: SharedTab;
  onTab: (tab: SharedTab) => void;
  onJumpTo: (messageId: number) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const { currentData: counts } = useGetSharedChatContentCountsQuery({ id: conversation.id });
  const filled = filledSharedTabs(counts);
  const numbered = counts && filled && filled.length > 0 ? counts : null;
  const shown = numbered ? TABS.filter((item) => sharedCount(numbered, item.id) > 0) : TABS;
  const current = shown.some((item) => item.id === tab) ? tab : shown[0].id;
  useEffect(() => {
    if (current !== tab) onTab(current);
  }, [current, tab, onTab]);

  return (
    <PanelFrame title={t("messages.sharedTitle")} onBack={onBack} onClose={onClose} bodyClassName="flex flex-col">
      <Tabs selectedKey={current} onSelectionChange={(key) => onTab(key as SharedTab)} className="flex min-h-0 flex-1 flex-col">
        <Tabs.ListContainer className="px-3 pt-3">
          <Tabs.List aria-label={t("messages.sharedTitle")} className="w-full">
            {shown.map((item) => (
              <Tabs.Tab key={item.id} id={item.id} className="flex-1">
                {t(item.label)}
                {numbered && (
                  <>
                    {" "}
                    <span className="tabular-nums opacity-70">{sharedCount(numbered, item.id).toLocaleString(locale)}</span>
                  </>
                )}
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
        {shown.map((item) => (
          <Tabs.Panel key={item.id} id={item.id} className="min-h-0 flex-1 overflow-y-auto scrollbar p-3">
            <SharedList conversation={conversation} myId={myId} kind={item.kind} empty={t(item.empty)} onJumpTo={onJumpTo} />
          </Tabs.Panel>
        ))}
      </Tabs>
    </PanelFrame>
  );
}

function SharedList({ conversation, myId, kind, empty, onJumpTo }: {
  conversation: ConversationDto;
  myId: number | undefined;
  kind: SharedChatContentKind;
  empty: string;
  onJumpTo: (messageId: number) => void;
}) {
  const { t, locale } = useLocale();
  const dispatch = useAppDispatch();
  const conversationId = conversation.id;
  // What was read stays for a while after the panel closes (see the endpoint): opened again, it is shown at once.
  const { currentData, isError, refetch, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } =
    useGetSharedChatContentPagesInfiniteQuery({ conversationId, kind });
  /**
   * Reads the first page as it is now and puts what is new on top of the list (what was deleted or edited away within
   * its reach goes), keeping the pages read further down and, through the anchor below, the reader's place in them.
   */
  const readLatest = useCallback(async () => {
    const request = dispatch(messagesApi.endpoints.readLatestSharedChatContent.initiate({ conversationId, kind }, { forceRefetch: true }));
    try {
      const latest = await request.unwrap();
      dispatch(messagesApi.util.updateQueryData("getSharedChatContentPages", { conversationId, kind }, (data) => void applyLatestSharedPage(data, latest)));
    } catch {
      // Only a refresh: the next message, or opening the list again, tries again.
    } finally {
      request.unsubscribe();
    }
  }, [dispatch, conversationId, kind]);
  // Shown from what was kept: brought up to date behind it.
  const [openedFromCache] = useState(currentData !== undefined);
  useEffect(() => {
    if (openedFromCache) void readLatest();
  }, [openedFromCache, readLatest]);
  // A message came or changed while it is open, or signals may have been missed. When many changed or went at once
  // (auto-deleted, deleted together), anywhere in what was read, every page read is read again.
  useHubSignal((signal) => {
    if (signal.kind === "Messages" && signal.conversationId === conversationId && signal.many) return void refetch();
    if ((signal.kind === "Messages" && signal.conversationId === conversationId && signal.messageId != null) || signal.kind === "Resync") void readLatest();
  });
  // The reader's place is kept while items come on top of what they look at (useScrollAnchor; its rows are the items,
  // marked with their message). At the top of the list nothing is held, so what comes is seen: for this list read
  // downwards the start of the scrolling, which `stickToBottom` means, is its top.
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    scroller.current = list.current?.closest<HTMLElement>('[data-slot="tabs-panel"]') ?? null;
  }, []);
  const sentinel = useLoadMore({ hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, rootMargin: "200px" });
  const items = useMemo(() => distinctItems(currentData?.pages), [currentData]);
  // The photos read so far, oldest first, for the viewer to go through.
  const gallery = useMemo<MediaItem[]>(
    () =>
      kind !== "Media"
        ? []
        : items
            .filter((item) => item.attachment?.kind === "Image")
            .map((item) => ({
              key: mediaKey(item.messageId, item.attachment!.id),
              attachment: item.attachment!,
              messageId: item.messageId,
              senderName: memberName(item.senderId, conversation.members, myId, t),
              sentAt: item.sentAt,
            }))
            .reverse(),
    [items, kind, conversation.members, myId, t],
  );

  useScrollAnchor(scroller, list, { stickToBottom: true }, [items]);

  const byline = (item: SharedChatItemDto) =>
    `${memberName(item.senderId, conversation.members, myId, t)} · ${listTime(item.sentAt, locale)}`;
  let body: ReactNode;
  if (!currentData) {
    body = isError ? (
      <Alert status="danger">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{t("messages.sharedLoadError")}</Alert.Title>
        </Alert.Content>
        <Button size="sm" variant="secondary" onPress={() => void refetch()}>{t("common.retry")}</Button>
      </Alert>
    ) : (
      <SharedSkeleton kind={kind} count={kind === "Media" ? 9 : 6} label={t("messages.sharedLoading")} />
    );
  } else if (items.length === 0) {
    body = <p className="p-4 text-center text-sm text-muted">{empty}</p>;
  } else {
    body = (
      <>
        {kind === "Media" ? (
          <MediaGalleryProvider items={gallery} onGoToMessage={onJumpTo}>
            <ul className="grid grid-cols-3 gap-1">
              {items.map((item) => (
                <li key={`${item.messageId}:${item.attachment!.id}`} data-message-id={item.messageId}>
                  {item.attachment!.kind === "Video" ? (
                    <VideoTile attachment={item.attachment!} onShowInChat={() => onJumpTo(item.messageId)} />
                  ) : (
                    <ImageTile attachment={item.attachment!} messageId={item.messageId} onShowInChat={() => onJumpTo(item.messageId)} />
                  )}
                </li>
              ))}
            </ul>
          </MediaGalleryProvider>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {items.map((item) =>
              kind === "Files" ? (
                <FileRow key={`${item.messageId}:${item.attachment!.id}`} messageId={item.messageId} attachment={item.attachment!} byline={byline(item)} onShowInChat={() => onJumpTo(item.messageId)} />
              ) : (
                <LinkRow key={`${item.messageId}:${item.url}`} messageId={item.messageId} url={item.url!} byline={byline(item)} onShowInChat={() => onJumpTo(item.messageId)} />
              ),
            )}
          </ul>
        )}
        {/* While more remain the list ends in placeholders; reaching them reads the next page. */}
        {hasNextPage && !isFetchNextPageError && (
          <div ref={sentinel} className="pt-1">
            <SharedSkeleton kind={kind} count={3} label={t("messages.sharedLoading")} />
          </div>
        )}
        {isFetchNextPageError && !isFetchingNextPage && (
          <div className="flex items-center justify-center gap-3 py-2 text-sm text-muted">
            {t("messages.sharedLoadError")}
            <Button size="sm" variant="secondary" onPress={() => void fetchNextPage()}>{t("common.retry")}</Button>
          </div>
        )}
      </>
    );
  }
  return <div ref={list}>{body}</div>;
}

/** What stands in for the tiles or rows on their way: the same shapes, so nothing jumps when they come. */
function SharedSkeleton({ kind, count, label }: { kind: SharedChatContentKind; count: number; label: string }) {
  return kind === "Media" ? (
    <div role="status" aria-label={label} className="grid grid-cols-3 gap-1">
      {Array.from({ length: count }, (_, i) => <Skeleton key={i} className="aspect-square rounded-lg" />)}
    </div>
  ) : (
    <div role="status" aria-label={label} className="flex flex-col gap-0.5">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3 p-1.5">
          <Skeleton className="size-10 shrink-0 rounded-lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-3/5 rounded-full" />
            <Skeleton className="h-3 w-2/5 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The corner button of a tile that shows it in the conversation (always there on touch screens). */
function TileShowInChat({ onPress }: { onPress: () => void }) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      aria-label={t("messages.showInChat")}
      title={t("messages.showInChat")}
      onClick={onPress}
      className="absolute end-1 top-1 flex size-6 items-center justify-center rounded-full bg-black/55 text-white opacity-0 outline-none transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus [@media(hover:none)]:opacity-100"
    >
      <Comment className="size-3.5" />
    </button>
  );
}

/**
 * An image of the grid: its smaller copy, downloaded while the tile is near the screen (those on it first), over its
 * blurred tiny copy or a placeholder; pressing it opens the viewer on the photos of the list.
 */
function ImageTile({ attachment, messageId, onShowInChat }: { attachment: ChatAttachmentDto; messageId: number; onShowInChat: () => void }) {
  const { t } = useLocale();
  const gallery = useMediaGallery();
  const key = mediaKey(messageId, attachment.id);
  const [seenRef, , level] = useSeen<HTMLDivElement>();
  const thumbnail = useChatThumbnail(attachment, level);
  const galleryRef = useGalleryThumbnail(key);
  // The tile (rounded) is what the image shrinks back into.
  const ref = useCallback((element: HTMLDivElement | null) => {
    seenRef(element);
    const forget = galleryRef(element);
    return () => {
      seenRef(null);
      forget?.();
    };
  }, [seenRef, galleryRef]);
  return (
    <div ref={ref} className="group relative aspect-square overflow-hidden rounded-lg bg-default">
      <button
        type="button"
        onClick={(event) => gallery?.open(key, event.currentTarget, { key, attachment, messageId })}
        aria-label={t("messages.openImage").replace("{name}", attachment.fileName)}
        className="relative flex size-full items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
      >
        <ChatThumbnailImage src={thumbnail} preview={attachment.preview} alt="" className="size-full object-cover" />
      </button>
      <TileShowInChat onPress={onShowInChat} />
    </div>
  );
}

function VideoTile({ attachment, onShowInChat }: { attachment: ChatAttachmentDto; onShowInChat: () => void }) {
  const { t } = useLocale();
  const [ref, seen] = useSeen<HTMLDivElement>();
  // Its address, and with it its first frame, are only asked for once the tile comes near the screen.
  const { data } = useGetChatMediaUrlQuery(seen ? attachment.id : skipToken, { refetchOnMountOrArgChange: 50 * 60 });
  const [isOpen, setOpen] = useState(false);
  return (
    <div ref={ref} className="group relative aspect-square overflow-hidden rounded-lg bg-default">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("messages.playVideo").replace("{name}", attachment.fileName)}
        className="relative flex size-full items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
      >
        {/* #t=0.1 makes the browser draw a first frame as the thumbnail. */}
        {data ? <video src={`${data.url}#t=0.1`} preload="metadata" muted playsInline className="pointer-events-none size-full object-cover" /> : <Skeleton aria-hidden className="absolute inset-0 rounded-none" />}
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex size-8 items-center justify-center rounded-full bg-black/55 text-white">
            <PlayFill className="size-4" />
          </span>
        </span>
      </button>
      <TileShowInChat onPress={onShowInChat} />
      <Modal.Backdrop isOpen={isOpen} onOpenChange={setOpen} variant="blur">
        <Modal.Container placement="center">
          <Modal.Dialog aria-label={attachment.fileName} className="w-[min(720px,calc(100vw-2rem))] max-w-none bg-transparent p-0 shadow-none">
            <Modal.CloseTrigger aria-label={t("common.close")} />
            {data && <video src={data.url} controls autoPlay className="max-h-[80dvh] w-full rounded-xl bg-black" />}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </div>
  );
}

function ShowInChatButton({ onPress }: { onPress: () => void }) {
  const { t } = useLocale();
  return (
    <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.showInChat")} className="shrink-0 text-muted" onPress={onPress}>
      <Comment className="size-4" />
    </Button>
  );
}

function FileRow({ messageId, attachment, byline, onShowInChat }: { messageId: number; attachment: ChatAttachmentDto; byline: string; onShowInChat: () => void }) {
  const { t } = useLocale();
  const download = useDownloadChatAttachment();
  return (
    <li data-message-id={messageId} className="flex items-center gap-1 rounded-xl p-1.5 hover:bg-default">
      <button
        type="button"
        onClick={() => download(attachment).catch(() => toast.danger(t("common.genericError")))}
        className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <FileFormatIcon fileName={attachment.fileName} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{attachment.fileName}</span>
          <span className="truncate text-xs text-muted">{formatFileSize(attachment.size)} · {byline}</span>
        </span>
      </button>
      <ShowInChatButton onPress={onShowInChat} />
    </li>
  );
}

function LinkRow({ messageId, url, byline, onShowInChat }: { messageId: number; url: string; byline: string; onShowInChat: () => void }) {
  return (
    <li data-message-id={messageId} className="flex items-center gap-1 rounded-xl p-1.5 hover:bg-default">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex min-w-0 flex-1 items-center gap-3 outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-default text-muted">
          <Globe className="size-5" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{siteOf(url)}</span>
          <span className="truncate text-xs text-accent">{url}</span>
          <span className="truncate text-xs text-muted">{byline}</span>
        </span>
      </a>
      <ShowInChatButton onPress={onShowInChat} />
    </li>
  );
}
