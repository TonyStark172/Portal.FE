"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { Skeleton, toast } from "@heroui/react";
import { ArrowDownToLine } from "@gravity-ui/icons";
import { FileFormatIcon, formatFileSize } from "@/features/posts/components/AttachmentList";
import type { ChatAttachmentDto } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { useGetChatMediaUrlQuery } from "../api";
import { useSeen } from "../hooks/useChatImage";
import { useChatThumbnail, useDownloadChatAttachment } from "../hooks/useChatMedia";
import { EnsureMediaGallery, mediaKey, useGalleryThumbnail, useMediaGallery, type MediaItem } from "./MediaGallery";

export { useChatThumbnail, useDownloadChatAttachment, useOpenedChatImage } from "../hooks/useChatMedia";

/** The largest a lone image is drawn in a bubble (CSS pixels); its smaller copy has twice as many for dense screens. */
const MAX_BUBBLE_HEIGHT = 288;
const MAX_BUBBLE_WIDTH = 320;
/** How long an image's smaller copy takes to fade in (the `duration-200` it is drawn with). */
const FADE_MS = 200;

/**
 * An image's smaller copy (`src`, once it is there) over what stands in for it, both filling the box they are drawn in
 * (which should be `relative` and clip what overflows): the tiny copy the server sent along (`preview`), blurred, or a
 * placeholder when there is none. The copy is shown once decoded, never half-painted, fading in over the blurred one,
 * which then goes. `onShown` is told when the copy is shown.
 */
export function ChatThumbnailImage({ src, preview, alt, className, onShown }: {
  src: string | undefined;
  preview: string | null | undefined;
  alt: string;
  className: string;
  onShown?: () => void;
}) {
  const [phase, setPhase] = useState<"waiting" | "fading" | "shown">("waiting");
  useEffect(() => {
    if (phase !== "fading") return;
    // Once the copy covers it, the blurred one goes (a timer: with reduced motion there is no transition to end).
    const timer = setTimeout(() => setPhase("shown"), FADE_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  return (
    <>
      {phase !== "shown" && preview && (
        // eslint-disable-next-line @next/next/no-img-element -- a data URL of a few hundred bytes sent with the message
        <img
          src={preview}
          alt=""
          aria-hidden
          // Scaled a little so its blurred edges stay outside the box.
          className="pointer-events-none absolute inset-0 size-full scale-115 object-cover blur-sm"
        />
      )}
      {phase === "waiting" && !preview && <Skeleton aria-hidden className="absolute inset-0 rounded-none" />}
      {src && (
        // eslint-disable-next-line @next/next/no-img-element -- an object URL of an authenticated download
        <img
          src={src}
          alt={alt}
          decoding="async"
          onLoad={(event) => {
            // Shown only once decoded: never a half-painted frame over what stands in for it.
            void event.currentTarget
              .decode()
              .catch(() => {})
              .then(() => {
                setPhase((current) => (current === "waiting" ? "fading" : current));
                onShown?.();
              });
          }}
          className={`relative transition-opacity duration-200 motion-reduce:transition-none ${
            phase === "waiting" ? "opacity-0" : "opacity-100"
          } ${className}`}
        />
      )}
    </>
  );
}

/** The size a lone image takes in a bubble, known before it loads when the server measured it. */
export function bubbleImageSize(attachment: Pick<ChatAttachmentDto, "width" | "height">): { width: number; height: number } | null {
  const { width, height } = attachment;
  if (!width || !height) return null;
  const scale = Math.min(1, MAX_BUBBLE_HEIGHT / height, MAX_BUBBLE_WIDTH / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * An image in a bubble: its blurred tiny copy (or a placeholder) in its final shape until its smaller copy is there
 * (nothing below it moves when it arrives), then the copy fading in. Pressing it opens the viewer of the gallery it is
 * in (the conversation's images), which downloads the image itself, ahead of the rest.
 */
function ChatImage({ attachment, messageId, single, flush }: {
  attachment: ChatAttachmentDto;
  messageId: number | undefined;
  single: boolean;
  /** Cut by what it is in (a bubble's corners): no rounding of its own. */
  flush: boolean;
}) {
  const { t } = useLocale();
  const gallery = useMediaGallery();
  const key = mediaKey(messageId, attachment.id);
  const [seenRef, , level] = useSeen<HTMLButtonElement>();
  const galleryRef = useGalleryThumbnail(key);
  const ref = useCallback((element: HTMLButtonElement | null) => {
    seenRef(element);
    const forget = galleryRef(element);
    return () => {
      seenRef(null);
      forget?.();
    };
  }, [seenRef, galleryRef]);
  const thumbnail = useChatThumbnail(attachment, level, true);
  const [shown, setShown] = useState(false);
  const size = single ? bubbleImageSize(attachment) : null;

  return (
    <button
      ref={ref}
      type="button"
      onClick={(event) => gallery?.open(key, event.currentTarget, { key, attachment, messageId })}
      aria-label={t("messages.openImage").replace("{name}", attachment.fileName)}
      style={size ? { width: size.width, aspectRatio: `${size.width} / ${size.height}` } : undefined}
      className={`relative block overflow-hidden bg-default outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
        flush ? "" : "rounded-xl"
      } ${single ? (size ? "mx-auto max-w-full" : `mx-auto max-w-full ${shown ? "" : "size-40"}`) : "aspect-square w-full"}`}
    >
      <ChatThumbnailImage
        src={thumbnail}
        preview={attachment.preview}
        alt={attachment.fileName}
        onShown={() => setShown(true)}
        className={single && !size ? "max-h-72 w-auto max-w-full object-contain" : "size-full object-cover"}
      />
    </button>
  );
}

/** A video that plays in place; its address is only asked for once it comes near the screen. */
function ChatVideo({ attachment, flush }: { attachment: ChatAttachmentDto; flush: boolean }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const { data } = useGetChatMediaUrlQuery(seen ? attachment.id : skipToken, { refetchOnMountOrArgChange: 50 * 60 });
  return (
    <div ref={ref} className="max-w-full">
      {data ? (
        <video src={data.url} controls preload="metadata" className={`mx-auto block max-h-72 max-w-full bg-black ${flush ? "" : "rounded-xl"}`} />
      ) : (
        <Skeleton className={`h-40 w-60 max-w-full ${flush ? "rounded-none" : "rounded-xl"}`} />
      )}
    </div>
  );
}

/** A file as a card: icon, name, size; pressing it downloads it. In a bubble it takes the bubble's own text colour. */
export function ChatFileCard({ attachment, mine, inBubble = false }: { attachment: ChatAttachmentDto; mine: boolean; inBubble?: boolean }) {
  const { t } = useLocale();
  const download = useDownloadChatAttachment();
  return (
    <button
      type="button"
      onClick={() => download(attachment).catch(() => toast.danger(t("common.genericError")))}
      className={`flex w-64 max-w-full items-center gap-3 rounded-xl border px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus ${
        inBubble ? "border-current/15 bg-current/8 hover:bg-current/12" : mine ? "border-accent/30 bg-accent/10" : "border-separator bg-surface"
      }`}
    >
      <FileFormatIcon fileName={attachment.fileName} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`truncate text-sm font-medium ${inBubble ? "" : "text-foreground"}`}>{attachment.fileName}</span>
        <span className={`text-xs ${inBubble ? "opacity-70" : "text-muted"}`}>{formatFileSize(attachment.size)}</span>
      </span>
      <ArrowDownToLine className={`size-4 shrink-0 ${inBubble ? "opacity-70" : "text-muted"}`} aria-label={t("messages.download")} />
    </button>
  );
}

/**
 * The attachments of a message (`messageId`, when it is one the server has): images in a grid (one alone at its own
 * shape), opening the viewer of the conversation's gallery when there is one (else of the message's own images); videos
 * that play in place; files as cards. `flush`: the images and videos have no rounding of their own and lie close
 * together, cut by what they are in (a bubble's corners, as Telegram's albums); `inBubble`: the files are drawn on a
 * bubble's colour.
 */
export function ChatAttachments({ attachments, messageId, mine, flush = false, inBubble = false }: {
  attachments: ChatAttachmentDto[];
  messageId?: number;
  mine: boolean;
  flush?: boolean;
  inBubble?: boolean;
}) {
  const images = attachments.filter((a) => a.kind === "Image");
  const videos = attachments.filter((a) => a.kind === "Video");
  const files = attachments.filter((a) => a.kind === "Attachment");
  const ownGallery = useMemo<MediaItem[]>(
    () => attachments.filter((a) => a.kind === "Image").map((attachment) => ({ key: mediaKey(messageId, attachment.id), attachment, messageId })),
    [attachments, messageId],
  );
  return (
    <div className={`flex max-w-full flex-col ${flush ? "items-stretch gap-0.5" : `gap-1 ${mine ? "items-end" : "items-start"}`}`}>
      {images.length > 0 && (
        <EnsureMediaGallery items={ownGallery}>
          <div
            className={
              images.length === 1
                ? "max-w-full"
                : `grid w-64 max-w-full ${flush ? "gap-0.5" : "gap-1"} ${images.length === 2 || images.length === 4 ? "grid-cols-2" : "grid-cols-3"}`
            }
          >
            {images.map((image) => <ChatImage key={image.id} attachment={image} messageId={messageId} single={images.length === 1} flush={flush} />)}
          </div>
        </EnsureMediaGallery>
      )}
      {videos.map((video) => <ChatVideo key={video.id} attachment={video} flush={flush} />)}
      {files.map((file) => <ChatFileCard key={file.id} attachment={file} mine={mine} inBubble={inBubble} />)}
    </div>
  );
}
