"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Button, Tooltip, toast } from "@heroui/react";
import { ListUl, PinSlash, Xmark } from "@gravity-ui/icons";
import { useUnpinChatMessageMutation, type ChatAttachmentDto, type ChatMessageDto } from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { useLocale } from "@/shared/i18n";
import { useChatThumbnail } from "../hooks/useChatMedia";
import { attachmentsLabel } from "../lib/messageText";
import { forgetStalePinnedBarHide, hidePinnedBar, isPinnedBarHidden, pinIndexAt, pinnedSignature } from "../lib/pinnedBar";
import { ChatThumbnailImage } from "./ChatAttachments";
import { ConfirmAction } from "./ConfirmAction";

/** The height of the bar's text (a title over a line of the message), which the indicator beside it spans (px). */
const HEIGHT = 36;
/** The space between two segments of the indicator (px). */
const GAP = 2;
/** Segments the indicator shows at once; with more pins it scrolls to the one shown (Telegram's four). */
const WINDOW = 4;

/**
 * Telegram's thin line down the start of the bar, cut into one segment per pin (the oldest at the top), the one shown
 * filled. Up to four share its height; with more, four are in view at a time and it scrolls to keep the one shown in
 * the middle, fading at an end beyond which there are more.
 */
function PinSegments({ count, current }: { count: number; current: number }) {
  const visible = Math.min(count, WINDOW);
  const segment = (HEIGHT - GAP * (visible - 1)) / visible;
  const step = segment + GAP;
  const track = count * step - GAP;
  const offset = Math.min(Math.max((current - (visible - 1) / 2) * step, 0), track - HEIGHT);
  const fadeTop = offset > 0;
  const fadeBottom = offset < track - HEIGHT;
  const mask = fadeTop || fadeBottom
    ? `linear-gradient(to bottom, ${fadeTop ? "transparent, black 6px" : "black"}, ${fadeBottom ? "black calc(100% - 6px), transparent" : "black"})`
    : undefined;
  return (
    <span
      aria-hidden
      data-testid="pin-segments"
      data-count={count}
      data-current={current}
      className="relative w-[3px] shrink-0 overflow-hidden"
      style={{ height: HEIGHT, maskImage: mask } as CSSProperties}
    >
      <span
        className="absolute inset-x-0 top-0 transition-transform duration-200 motion-reduce:transition-none"
        style={{ height: track, transform: `translateY(${-offset}px)` }}
      >
        {Array.from({ length: count }, (_, index) => (
          <span
            key={index}
            className={`absolute inset-x-0 rounded-full transition-colors duration-200 ${index === current ? "bg-accent" : "bg-accent/30"}`}
            style={{ top: index * step, height: segment }}
          />
        ))}
      </span>
    </span>
  );
}

/** A small copy of a pinned image, beside its text (Telegram's pinned-message media). */
function PinnedThumbnail({ attachment }: { attachment: ChatAttachmentDto }) {
  const src = useChatThumbnail(attachment, true);
  return (
    <span aria-hidden className="relative size-9 shrink-0 overflow-hidden rounded-md bg-default">
      <ChatThumbnailImage src={src} preview={attachment.preview} alt="" className="size-full object-cover" />
    </span>
  );
}

/** The id of the newest message among rows (one the server has), or null when there is none. */
function newestOf(rows: HTMLElement[]): number | null {
  const ids = rows.map((row) => Number(row.dataset.messageId)).filter((id) => Number.isFinite(id) && id > 0);
  return ids.length > 0 ? Math.max(...ids) : null;
}

/** Keys that scroll a list down, towards the latest messages. */
const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End"]);

/**
 * The bar over a conversation's messages about its pins, as Telegram's. It shows the pin nearest above the message at
 * the bottom of the view (else the oldest), titled "Pinned message", or "Pinned message #N" (counting from the oldest)
 * for any but the newest, with a line cut into one segment per pin marking which it is. Pressing it takes the reader to
 * that message and moves the bar on to the next older pin, around to the newest after the oldest; while the reader goes
 * round so, scrolling does not take the bar back to a newer pin until they scroll down themselves. At its end: the way to
 * the list of pins (with more than one), and unpinning the one shown (after a question), or, for those who may not,
 * hiding the bar until the pins change.
 */
export function PinnedBar({ conversationId, myId, pinned, canPin, scroller, rowsInView, busy, version, onJump, onOpenList, onUnpinned }: {
  conversationId: number;
  myId: number | undefined;
  /** The conversation's pins as the server lists them (not known yet: undefined). */
  pinned: ChatMessageDto[] | undefined;
  canPin: boolean;
  scroller: RefObject<HTMLElement | null>;
  /** The message rows in view, top to bottom. */
  rowsInView: () => HTMLElement[];
  /** A jump on its way: what is in view meanwhile does not move the bar. */
  busy: RefObject<boolean>;
  /** Changes whenever the rows of the list may have (the messages loaded): the bar looks at the view again. */
  version: unknown;
  onJump: (messageId: number) => void;
  onOpenList: () => void;
  /** A pin taken off from the bar. */
  onUnpinned: (messageId: number) => void;
}) {
  const { t } = useLocale();
  // The pins by their messages, the newest message first: what the bar goes through.
  const ids = useMemo(() => (pinned ?? []).map((message) => message.id).sort((a, b) => b - a), [pinned]);
  const signature = pinnedSignature(ids);
  const byId = useMemo(() => new Map((pinned ?? []).map((message) => [message.id, message])), [pinned]);

  // Where the bar is: a message id, the pin shown being the nearest at or above it (the latest messages at first).
  const [cursor, setCursor] = useState(Number.POSITIVE_INFINITY);
  const cursorNow = useRef(cursor);
  const idsNow = useRef(ids);
  useEffect(() => {
    idsNow.current = ids;
  }, [ids]);
  const moveTo = useCallback((messageId: number) => {
    cursorNow.current = messageId;
    setCursor(messageId);
  }, []);
  // Going round the pins with the bar: only older pins come from scrolling, and none once back at the newest, until the
  // reader scrolls down themselves (Telegram's waitForScrollBottom).
  const following = useRef(false);

  /** Follows the view: the pin for the message at its bottom. */
  const follow = useCallback(() => {
    const pins = idsNow.current;
    if (pins.length === 0 || busy.current) return;
    const bottom = newestOf(rowsInView());
    if (bottom === null) return;
    if (following.current) {
      const shown = pinIndexAt(pins, cursorNow.current);
      if (shown === 0 || pinIndexAt(pins, bottom) <= shown) return;
    }
    if (pinIndexAt(pins, bottom) !== pinIndexAt(pins, cursorNow.current)) moveTo(bottom);
    else cursorNow.current = bottom;
  }, [busy, rowsInView, moveTo]);

  // As the reader scrolls (once a frame), and when the list or the pins change.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        follow();
      });
    };
    // The reader scrolling down themselves ends going round: the bar follows the view again.
    const down = () => {
      if (!following.current) return;
      following.current = false;
      onScroll();
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY > 0) down();
    };
    let touchY: number | null = null;
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (touchY !== null && y !== undefined && y < touchY - 4) down();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (DOWN_KEYS.has(event.key) || (event.key === " " && !event.shiftKey)) down();
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    box.addEventListener("wheel", onWheel, { passive: true });
    box.addEventListener("touchstart", onTouchStart, { passive: true });
    box.addEventListener("touchmove", onTouchMove, { passive: true });
    box.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", onScroll);
      box.removeEventListener("wheel", onWheel);
      box.removeEventListener("touchstart", onTouchStart);
      box.removeEventListener("touchmove", onTouchMove);
      box.removeEventListener("keydown", onKeyDown);
    };
  }, [scroller, follow]);
  useEffect(() => {
    const frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [follow, signature, version]);

  // Hidden by someone who may not unpin, until the pins change (then it is forgotten).
  // Read where it is kept at each drawing (a small read); hiding draws again.
  const [, setHiddenAt] = useState(0);
  const hidden = !canPin && myId !== undefined && isPinnedBarHidden(myId, conversationId, ids);
  useEffect(() => {
    if (pinned !== undefined && myId !== undefined) forgetStalePinnedBarHide(myId, conversationId, idsNow.current);
  }, [pinned, myId, conversationId, signature]);

  const [unpinUnder, setUnpinUnder] = useState<ChatMessageDto | null>(null);
  const [unpin, { isLoading: isUnpinning }] = useUnpinChatMessageMutation();

  const index = pinIndexAt(ids, cursor);
  const shown = index === -1 ? undefined : byId.get(ids[index]);
  if (!shown || hidden) return null;

  const count = ids.length;
  const title = index === 0 ? t("messages.pinBar.title") : t("messages.pinBar.titleNumbered").replace("{number}", String(count - index));
  const text = shown.kind === "Poll" ? `📊 ${shown.content}` : shown.content || attachmentsLabel(shown.attachments.map((a) => a.kind), t);
  const image = shown.attachments.find((attachment) => attachment.kind === "Image");

  const goToShown = () => {
    onJump(shown.id);
    following.current = true;
    moveTo(ids[index + 1] ?? ids[0]);
  };
  const hide = () => {
    if (myId === undefined) return;
    hidePinnedBar(myId, conversationId, ids);
    setHiddenAt(Date.now());
    toast.info(t("messages.pinBar.hidden"));
  };

  return (
    <div className="flex items-center gap-1 border-b border-separator py-1 ps-3 pe-2" data-testid="pinned-bar">
      <button
        type="button"
        onClick={goToShown}
        aria-label={`${title}: ${text}`}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <PinSegments count={count} current={count - 1 - index} />
        {image && <PinnedThumbnail key={image.id} attachment={image} />}
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-xs font-medium text-accent">{title}</span>
          <span className="truncate text-sm">{text}</span>
        </span>
      </button>
      {count > 1 && (
        <Tooltip delay={400}>
          <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.pinnedCount").replace("{count}", String(count))} onPress={onOpenList}>
            <ListUl className="size-4" />
          </Button>
          <Tooltip.Content>{t("messages.pinnedCount").replace("{count}", String(count))}</Tooltip.Content>
        </Tooltip>
      )}
      {canPin ? (
        <Tooltip delay={400}>
          <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.action.unpin")} onPress={() => setUnpinUnder(shown)}>
            <PinSlash className="size-4" />
          </Button>
          <Tooltip.Content>{t("messages.action.unpin")}</Tooltip.Content>
        </Tooltip>
      ) : (
        <Tooltip delay={400}>
          <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.pinBar.hide")} onPress={hide}>
            <Xmark className="size-4" />
          </Button>
          <Tooltip.Content>{t("messages.pinBar.hide")}</Tooltip.Content>
        </Tooltip>
      )}
      {unpinUnder && (
        <ConfirmAction
          title={t("messages.pinBar.unpinTitle")}
          message={t("messages.pinBar.unpinConfirm")}
          confirmLabel={t("messages.action.unpin")}
          isPending={isUnpinning}
          onConfirm={() =>
            unpin({ messageId: unpinUnder.id }).unwrap()
              .then(() => onUnpinned(unpinUnder.id))
              .catch((failure) => toast.danger(toApiProblem(failure).detail ?? t("common.genericError")))
              .finally(() => setUnpinUnder(null))
          }
          onClose={() => setUnpinUnder(null)}
        />
      )}
    </div>
  );
}
