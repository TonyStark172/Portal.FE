"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "react-aria-components/Dialog";
import { Modal, ModalOverlay } from "react-aria-components/Modal";
import { Button, toast } from "@heroui/react";
import { ArrowDownToLine, ChevronLeft, ChevronRight, Comment, MagnifierMinus, MagnifierPlus, Xmark } from "@gravity-ui/icons";
import type { ChatAttachmentDto } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { useChatThumbnail, useDownloadChatAttachment, useOpenedChatImage, usePreloadedChatImage } from "../hooks/useChatMedia";
import { useZoomPan } from "../hooks/useZoomPan";
import { fitSize, maxScale, prefersReducedMotion, thumbnailFrame, visibleShare, ZOOM_STEP, type Size } from "../lib/mediaViewer";
import { dateTime } from "../lib/messageTime";

/** An image the viewer can show, with where it comes from. */
export type MediaItem = {
  /** Unique in its gallery (an image forwarded is another message's too). */
  key: string;
  attachment: ChatAttachmentDto;
  messageId?: number;
  senderName?: string;
  sentAt?: string;
};

const OPEN_MS = 260;
const CLOSE_MS = 220;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";
/** The room left around the image: the bar at the top (and as much below it, so it stays in the middle), the arrows at its sides. */
const BAR_PX = 56;
const SIDE_PX = 72;
const NARROW_SIDE_PX = 8;
/** At least this much of a thumbnail has to be in view for the image to grow out of it or shrink back into it. */
const THUMBNAIL_IN_VIEW = 0.5;
/** The shape assumed for an image whose size is not known yet. */
const UNKNOWN_SIZE: Size = { width: 4, height: 3 };

function useViewportSize(): Size {
  const [size, setSize] = useState<Size>(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const update = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return size;
}

/** The thumbnail an image may grow out of or shrink back into: only one well in view. */
function thumbnailInView(element: HTMLElement | undefined): HTMLElement | undefined {
  return element?.isConnected && visibleShare(element) >= THUMBNAIL_IN_VIEW ? element : undefined;
}
const radiusOf = (element: HTMLElement) => parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
const settled = (animations: Animation[]) => Promise.all(animations.map((animation) => animation.finished.catch(() => undefined))).then(() => undefined);

/**
 * The images of a conversation, one at a time over the whole screen, as on Telegram: the image grows out of the thumbnail
 * opened and shrinks back into the one of the image shown when closed (or fades, when that one is out of view or the
 * image is zoomed); its smaller copy at once, the image itself over it when it has come. It zooms (wheel, pinch, double
 * click, + and −) and is dragged about once zoomed; the arrows (keys, buttons, a swipe) go to the image before or after,
 * in the order they were sent; Esc, ✕, a tap beside it or a drag down closes it, the focus going back to the thumbnail.
 * With reduced motion nothing grows, shrinks or slides.
 */
export function MediaViewer({ items, start, isOpen, onClose, thumbnailOf, onGoToMessage }: {
  /** The gallery, oldest first. */
  items: MediaItem[];
  /** The image opened. */
  start: MediaItem;
  isOpen: boolean;
  onClose: () => void;
  /** The thumbnail of an image of the gallery, while it is on the page. */
  thumbnailOf: (key: string) => HTMLElement | undefined;
  /** Shows the message an image was sent with in the conversation. */
  onGoToMessage?: (messageId: number) => void;
}) {
  const { t, locale } = useLocale();
  const download = useDownloadChatAttachment();
  const [current, setCurrent] = useState(start);
  const index = items.findIndex((item) => item.key === current.key);
  const previous = index > 0 ? items[index - 1] : undefined;
  const next = index >= 0 ? items[index + 1] : undefined;
  usePreloadedChatImage(previous?.attachment);
  usePreloadedChatImage(next?.attachment);

  const viewport = useViewportSize();
  const [measured, setMeasured] = useState<{ key: string; size: Size } | null>(null);
  const { width, height } = current.attachment;
  const natural = width && height ? { width, height } : measured?.key === current.key ? measured.size : UNKNOWN_SIZE;
  const side = viewport.width >= 768 ? SIDE_PX : NARROW_SIDE_PX;
  const fitted = fitSize(natural, {
    width: Math.max(1, viewport.width - 2 * side),
    height: Math.max(1, viewport.height - 2 * BAR_PX),
  });

  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const chrome = useRef<HTMLDivElement>(null);
  // How the viewer goes when closed: shrinking into the thumbnail when it can, or fading (when going to the message).
  const closing = useRef<"shrink" | "fade">("shrink");

  const go = (step: -1 | 1) => {
    const target = step < 0 ? previous : next;
    if (!target) return;
    setCurrent(target);
    zoom.reset();
    if (!prefersReducedMotion()) frame.current?.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
  };
  const zoom = useZoomPan(stage, {
    fitted,
    stage: viewport,
    max: maxScale(natural, fitted),
    image,
    hasPrevious: previous !== undefined,
    hasNext: next !== undefined,
    onSwipe: go,
    onDismiss: onClose,
  });
  const { view, offset } = zoom;

  /** The image grows out of the thumbnail opened (in view), else fades in; the dark backdrop and the bars fade in. */
  const enter = () => {
    if (prefersReducedMotion() || !frame.current || !backdrop.current || !chrome.current) return;
    const options = { duration: OPEN_MS, easing: EASE };
    backdrop.current.animate([{ opacity: 0 }, { opacity: 1 }], options);
    chrome.current.animate([{ opacity: 0 }, { opacity: 1 }], options);
    const thumbnail = thumbnailInView(thumbnailOf(start.key));
    if (thumbnail) {
      const from = thumbnailFrame(thumbnail.getBoundingClientRect(), frame.current.getBoundingClientRect(), radiusOf(thumbnail));
      frame.current.animate([from, { transform: "none", clipPath: "inset(0px 0px round 0px)" }], options);
    } else {
      frame.current.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "none" }], options);
    }
  };

  /**
   * The reverse, from where the image is (dragged down, maybe): into the thumbnail of the image shown when it is in view
   * and the image is not zoomed, else fading out. Resolves when done, when the viewer is taken away.
   */
  const exit = (): Promise<void> | undefined => {
    if (prefersReducedMotion() || !frame.current || !backdrop.current || !chrome.current) return undefined;
    const options: KeyframeAnimationOptions = { duration: CLOSE_MS, easing: EASE, fill: "forwards" };
    const animations = [
      backdrop.current.animate([{ opacity: getComputedStyle(backdrop.current).opacity }, { opacity: 0 }], options),
      chrome.current.animate([{ opacity: 1 }, { opacity: 0 }], options),
    ];
    const moved = `translate(${offset.x}px, ${offset.y}px)`;
    const thumbnail = closing.current === "shrink" && view.scale <= 1.01 ? thumbnailInView(thumbnailOf(current.key)) : undefined;
    if (thumbnail) {
      const element = frame.current;
      // Where the image is laid out (the screen is the viewer's box), before it was dragged.
      const box = { left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight };
      const to = thumbnailFrame(thumbnail.getBoundingClientRect(), box, radiusOf(thumbnail));
      animations.push(element.animate([{ transform: moved, clipPath: "inset(0px 0px round 0px)" }, to], options));
    } else {
      animations.push(frame.current.animate([{ opacity: 1, transform: moved }, { opacity: 0, transform: `${moved} scale(0.94)` }], options));
    }
    return settled(animations);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case "ArrowLeft":
        go(-1);
        break;
      case "ArrowRight":
        go(1);
        break;
      case "+":
      case "=":
        zoom.zoomBy(ZOOM_STEP);
        break;
      case "-":
      case "_":
        zoom.zoomBy(1 / ZOOM_STEP);
        break;
      case "0":
        zoom.reset();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  // The dialog takes no key handler of its own: one listener, calling the handler of the latest render.
  const keyHandler = useRef(onKeyDown);
  useLayoutEffect(() => {
    keyHandler.current = onKeyDown;
  });
  const dialogRef = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    element.addEventListener("keydown", listener);
    return () => element.removeEventListener("keydown", listener);
  }, []);

  const smooth = !prefersReducedMotion();
  const { attachment } = current;
  const position = index >= 0 && items.length > 1
    ? t("messages.viewer.position").replace("{index}", String(index + 1)).replace("{count}", String(items.length))
    : null;
  const byline = [current.senderName, current.sentAt ? dateTime(current.sentAt, locale) : null].filter(Boolean).join(" · ");
  const messageId = current.messageId;
  const canGoToMessage = onGoToMessage !== undefined && messageId !== undefined && messageId > 0;
  const goToMessage = () => {
    if (!onGoToMessage || messageId === undefined) return;
    closing.current = "fade";
    onClose();
    onGoToMessage(messageId);
  };

  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onEnter={enter}
      onExit={exit}
      className="fixed inset-0 z-(--z-index-overlay)"
    >
      <Modal className="size-full outline-none">
        <Dialog ref={dialogRef} aria-label={t("messages.viewer.label")} className="relative size-full overflow-hidden text-white outline-none select-none">
          <div
            ref={backdrop}
            aria-hidden
            className="absolute inset-0 bg-black/90"
            style={{ opacity: 1 - Math.min(0.6, Math.abs(offset.y) / 400) }}
          />
          <div ref={stage} data-testid="media-stage" className="absolute inset-0 touch-none" {...zoom.stageProps}>
            <div
              ref={frame}
              className="absolute"
              style={{
                left: (viewport.width - fitted.width) / 2,
                top: (viewport.height - fitted.height) / 2,
                width: fitted.width,
                height: fitted.height,
                transform: `translate(${offset.x}px, ${offset.y}px)`,
                transition: offset.smooth && smooth ? "transform 200ms ease-out" : undefined,
              }}
            >
              <div
                ref={image}
                role="img"
                aria-label={attachment.fileName}
                data-scale={view.scale}
                className={`relative size-full ${view.scale > 1.01 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
                style={{
                  transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                  transition: zoom.smooth && smooth ? "transform 200ms ease-out" : undefined,
                }}
              >
                <ViewerImage
                  key={current.key}
                  attachment={attachment}
                  onMeasured={(size) => setMeasured({ key: current.key, size })}
                />
              </div>
            </div>
          </div>

          <div ref={chrome} className="pointer-events-none absolute inset-0">
            <header className="pointer-events-auto absolute inset-x-0 top-0 flex h-14 items-center gap-3 bg-linear-to-b from-black/70 to-transparent ps-4 pe-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{byline || attachment.fileName}</span>
                {byline && <span className="truncate text-xs text-white/70">{attachment.fileName}</span>}
              </div>
              {position && (
                <span aria-live="polite" data-testid="media-position" className="shrink-0 text-sm tabular-nums text-white/80">
                  {position}
                </span>
              )}
              <span className="flex shrink-0 items-center">
                <BarButton label={t("messages.viewer.zoomOut")} isDisabled={view.scale <= 1.01} onPress={() => zoom.zoomBy(1 / ZOOM_STEP)}>
                  <MagnifierMinus className="size-4" />
                </BarButton>
                <BarButton label={t("messages.viewer.zoomIn")} onPress={() => zoom.zoomBy(ZOOM_STEP)}>
                  <MagnifierPlus className="size-4" />
                </BarButton>
                <BarButton label={t("messages.download")} onPress={() => download(attachment).catch(() => toast.danger(t("common.genericError")))}>
                  <ArrowDownToLine className="size-4" />
                </BarButton>
                {canGoToMessage && (
                  <BarButton label={t("messages.showInChat")} onPress={goToMessage}>
                    <Comment className="size-4" />
                  </BarButton>
                )}
                <BarButton label={t("common.close")} onPress={onClose}>
                  <Xmark className="size-5" />
                </BarButton>
              </span>
            </header>
            {previous && (
              <SideButton label={t("messages.viewer.previous")} className="start-2" onPress={() => go(-1)}>
                <ChevronLeft className="size-6" />
              </SideButton>
            )}
            {next && (
              <SideButton label={t("messages.viewer.next")} className="end-2" onPress={() => go(1)}>
                <ChevronRight className="size-6" />
              </SideButton>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function BarButton({ label, isDisabled, onPress, children }: { label: string; isDisabled?: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <Button isIconOnly variant="ghost" aria-label={label} isDisabled={isDisabled} onPress={onPress} className="text-white hover:bg-white/15 data-[pressed=true]:bg-white/20">
      {children}
    </Button>
  );
}

function SideButton({ label, className, onPress, children }: { label: string; className: string; onPress: () => void; children: ReactNode }) {
  return (
    <Button
      isIconOnly
      variant="ghost"
      aria-label={label}
      onPress={onPress}
      className={`pointer-events-auto absolute top-1/2 size-11 -translate-y-1/2 rounded-full bg-black/40 text-white hover:bg-black/60 ${className}`}
    >
      {children}
    </Button>
  );
}

/**
 * The image shown: its smaller copy at once (downloaded already, in most cases), over its blurred tiny copy until then;
 * the image itself in its place once it has come and is decoded, so it only ever gets sharper.
 */
function ViewerImage({ attachment, onMeasured }: { attachment: ChatAttachmentDto; onMeasured: (size: Size) => void }) {
  const thumbnail = useChatThumbnail(attachment, true, true);
  const original = useOpenedChatImage(attachment, true);
  const [shown, setShown] = useState(false);
  const measure = (element: HTMLImageElement) => {
    if (element.naturalWidth && element.naturalHeight) onMeasured({ width: element.naturalWidth, height: element.naturalHeight });
  };
  return (
    <>
      {!shown && !thumbnail && attachment.preview && (
        // eslint-disable-next-line @next/next/no-img-element -- a data URL of a few hundred bytes sent with the message
        <img src={attachment.preview} alt="" aria-hidden draggable={false} className="absolute inset-0 size-full object-contain blur-md" />
      )}
      {!shown && thumbnail && (
        // eslint-disable-next-line @next/next/no-img-element -- an object URL of an authenticated download
        <img
          src={thumbnail}
          alt=""
          aria-hidden
          draggable={false}
          onLoad={(event) => measure(event.currentTarget)}
          className="absolute inset-0 size-full object-contain"
        />
      )}
      {original && (
        // eslint-disable-next-line @next/next/no-img-element -- an object URL of an authenticated download
        <img
          src={original}
          alt=""
          aria-hidden
          draggable={false}
          decoding="async"
          data-original
          onLoad={(event) => {
            const element = event.currentTarget;
            measure(element);
            void element.decode().catch(() => {}).then(() => setShown(true));
          }}
          className={`absolute inset-0 size-full object-contain ${shown ? "" : "opacity-0"}`}
        />
      )}
    </>
  );
}
