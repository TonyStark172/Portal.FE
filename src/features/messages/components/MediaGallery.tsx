"use client";

import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatMessageDto, ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { isUnconfirmed } from "../lib/messagePages";
import { memberName } from "../lib/messageText";
import { MediaViewer, type MediaItem } from "./MediaViewer";

export type { MediaItem };

/** What tells an image of a gallery apart: the message it was sent with, and the file. */
export const mediaKey = (messageId: number | null | undefined, attachmentId: string) => `${messageId ?? "-"}:${attachmentId}`;

type Gallery = {
  /**
   * Opens the viewer on an image, from its thumbnail (`opener`): among the gallery's images when it is one of them, else
   * on its own (`fallback`, e.g. a message still on its way).
   */
  open: (key: string, opener: HTMLElement, fallback: MediaItem) => void;
  /** Makes a thumbnail known, so the image can shrink back into it; returns the means to forget it. */
  register: (key: string, element: HTMLElement) => () => void;
};

const GalleryContext = createContext<Gallery | null>(null);

/** The gallery the thumbnails below belong to, if any. */
export function useMediaGallery(): Gallery | null {
  return use(GalleryContext);
}

/** A ref for the thumbnail of an image of the gallery (React calls what it returns when the element goes). */
export function useGalleryThumbnail(key: string): (element: HTMLElement | null) => (() => void) | undefined {
  const gallery = useMediaGallery();
  return useCallback((element: HTMLElement | null) => (element && gallery ? gallery.register(key, element) : undefined), [gallery, key]);
}

/**
 * The images a viewer goes through (`items`, oldest first, as they are now: more may come while it is open) for the
 * thumbnails inside it, and the viewer itself, opened by any of them.
 */
export function MediaGalleryProvider({ items, onGoToMessage, children }: {
  items: MediaItem[];
  onGoToMessage?: (messageId: number) => void;
  children: ReactNode;
}) {
  const latest = useRef(items);
  useEffect(() => {
    latest.current = items;
  }, [items]);
  const thumbnails = useRef(new Map<string, HTMLElement>());
  // Each opening is a viewer of its own (from the image opened), kept while it closes.
  const [session, setSession] = useState<{ id: number; start: MediaItem; alone: boolean } | null>(null);
  const [isOpen, setOpen] = useState(false);

  const gallery = useMemo<Gallery>(() => ({
    open(key, opener, fallback) {
      const start = latest.current.find((item) => item.key === key);
      // The focus goes back there when the viewer closes, whether or not the click put it there (Safari does not).
      if (document.activeElement !== opener) opener.focus({ preventScroll: true });
      setSession((current) => ({ id: (current?.id ?? 0) + 1, start: start ?? fallback, alone: !start }));
      setOpen(true);
    },
    register(key, element) {
      thumbnails.current.set(key, element);
      return () => {
        if (thumbnails.current.get(key) === element) thumbnails.current.delete(key);
      };
    },
  }), []);
  const thumbnailOf = useCallback((key: string) => thumbnails.current.get(key), []);
  const close = useCallback(() => setOpen(false), []);

  return (
    <GalleryContext value={gallery}>
      {children}
      {session && (
        <MediaViewer
          key={session.id}
          items={session.alone ? [session.start] : items}
          start={session.start}
          isOpen={isOpen}
          onClose={close}
          thumbnailOf={thumbnailOf}
          onGoToMessage={onGoToMessage}
        />
      )}
    </GalleryContext>
  );
}

/** A gallery of `items` for what is not in one already (an attachment list on its own); else the one it is in. */
export function EnsureMediaGallery({ items, children }: { items: MediaItem[]; children: ReactNode }) {
  return useMediaGallery() ? children : <MediaGalleryProvider items={items}>{children}</MediaGalleryProvider>;
}

/**
 * The images of a conversation's loaded messages (`messages`, newest first, as the thread has them) as one gallery, in
 * the order they were sent, with who sent each and when; not those recalled, nor those of messages still on their way.
 */
export function ChatMediaGallery({ messages, members, myId, onGoToMessage, children }: {
  messages: ChatMessageDto[];
  members: ConversationMemberDto[];
  myId: number | undefined;
  onGoToMessage: (messageId: number) => void;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const items = useMemo(() => {
    const list: MediaItem[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.isRecalled || isUnconfirmed(message)) continue;
      for (const attachment of message.attachments) {
        if (attachment.kind !== "Image") continue;
        list.push({
          key: mediaKey(message.id, attachment.id),
          attachment,
          messageId: message.id,
          senderName: memberName(message.senderId, members, myId, t),
          sentAt: message.sentAt,
        });
      }
    }
    return list;
  }, [messages, members, myId, t]);
  return <MediaGalleryProvider items={items} onGoToMessage={onGoToMessage}>{children}</MediaGalleryProvider>;
}
