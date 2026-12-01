"use client";

import { memo, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Button, Checkbox, Dropdown, Tooltip } from "@heroui/react";
import {
  ArrowShapeTurnUpRight,
  ArrowUturnCcwLeft,
  Check,
  CheckDouble,
  CircleExclamation,
  Clock,
  Ellipsis,
  FaceSmile,
  Pin,
} from "@gravity-ui/icons";
import type { ChatMessageDto, ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { isUnconfirmed } from "../lib/messagePages";
import { clockTime } from "../lib/messageTime";
import { swallowNextClick, useLongPress } from "../hooks/useLongPress";
import { useOutboxStatus } from "../lib/outbox";
import { peerStyle } from "../lib/peerColor";
import { myReactionOf, reactionsLeft, readersOf } from "../lib/reactions";
import { attachmentsLabel, isEmojiOnly, memberName, mentionsReader, pinJumpTarget, recalledText, richText, systemText } from "../lib/messageText";
import { ChatAttachments } from "./ChatAttachments";
import { MessageMention } from "./MessageMention";
import {
  menuItems,
  messageMenuEntries,
  OPEN_RULES,
  runMenuEntry,
  type MenuExtras,
  type MessageAction,
  type MessageRules,
  type ReactionsTab,
} from "./MessageMenu";
import { PollCard } from "./PollCard";
import { ReactionChips } from "./ReactionChips";
import { ReactionPopover } from "./ReactionPopover";

export { canEditMessage, EDIT_WINDOW_MS, type MessageAction } from "./MessageMenu";

/** What, under a double click, is not the message itself: there a double click does what it does, not answer. */
const OWN_CLICKS = "a, button, input, textarea, select, img, video, [role=button], [data-reaction]";
/** What, under a tap, is not the message itself: there a tap does what it does, not open the message's menu. */
const OWN_TAPS = `${OWN_CLICKS}, audio, label, summary, [role=checkbox], [role=radio], [role=link]`;

/** The text the reader has selected inside `container`, if any. */
function selectedText(container: Element | null): string | undefined {
  const selection = window.getSelection();
  if (!container || !selection || selection.isCollapsed) return undefined;
  if (!container.contains(selection.anchorNode) && !container.contains(selection.focusNode)) return undefined;
  return selection.toString().trim() || undefined;
}

export type MessageItemProps = {
  message: ChatMessageDto;
  members: ConversationMemberDto[];
  isGroup: boolean;
  /**
   * What the reader's role and the group's rules let them do to it (see messageRules): one object for the whole thread,
   * so the rows are not drawn again. A direct conversation's by default.
   */
  rules?: MessageRules;
  myId: number | undefined;
  /** The reader as a member (name, avatar), for their face on the reaction they chose; undefined until known. */
  me?: ConversationMemberDto;
  /** Its reactions were new to the reader and were just seen: their chips grow and settle once. */
  popReactions?: boolean;
  /** First of a run from the same person: a little space above, and in a group their name. */
  startsGroup: boolean;
  /** Last of a run: the other person's avatar beside it. */
  endsGroup: boolean;
  /** Members whose reading stops at this message, shown as small avatars under it. */
  seenBy: ConversationMemberDto[];
  /** The clock the edit window is measured by (ms). */
  now: number;
  onAction: (action: MessageAction, message: ChatMessageDto) => void;
  /** Reacts with `emoji` (null: takes the reader's back), picked from `source` (where it flies to the chip from). */
  onReact: (message: ChatMessageDto, emoji: string | null, source?: Element | null) => void;
  /** Opens the list of who reacted (or saw it), on a tab. */
  onShowReactions: (message: ChatMessageDto, tab?: ReactionsTab) => void;
  /** Opens the message's menu at a point (a right click, a tap on a touch screen, the keyboard's menu key). */
  onOpenMenu: (message: ChatMessageDto, at: { x: number; y: number } & MenuExtras) => void;
  /** Opens the menu of a reaction's chip: who chose that emoji. */
  onReactionMenu: (message: ChatMessageDto, emoji: string, chip: HTMLElement) => void;
  onJumpTo: (messageId: number) => void;
  onVote: (message: ChatMessageDto, optionIds: number[]) => Promise<unknown>;
  onAddPollOption: (message: ChatMessageDto, text: string) => Promise<unknown>;
  onShowPollVotes: (message: ChatMessageDto) => void;
  /**
   * Messages are being selected (see selection): a selectable row shows a round checkbox and a click anywhere on it
   * toggles it, nothing else in the row answers (no media, links, menus, actions); the rest of the thread is inert.
   */
  selecting?: boolean;
  /** This one is selected. */
  selected?: boolean;
  /**
   * Toggles this one; `range` (Shift held): selects everything from the last one toggled to it instead. Also how a long
   * touch starts selecting, with this one.
   */
  onToggleSelect?: (message: ChatMessageDto, range: boolean) => void;
};

/**
 * A line about the group ("Lan renamed the group…"); a pin line takes to the message pinned, unless that is from before
 * the reader joined a group hiding its history, or recalled (see pinJumpTarget).
 */
function SystemLine({ message, members, myId, onJumpTo, selecting }: Pick<MessageItemProps, "message" | "members" | "myId" | "onJumpTo" | "selecting">) {
  const { t } = useLocale();
  const text = systemText(message, members, myId, t);
  const pinned = pinJumpTarget(message);
  return (
    // Not selectable: out of reach while messages are selected.
    <div id={`message-${message.id}`} data-message-id={message.id} inert={selecting || undefined} className="message-row my-1.5 flex justify-center px-6">
      {pinned !== null ? (
        <button type="button" onClick={() => onJumpTo(pinned)} className="flex items-center gap-1 text-center text-xs text-muted hover:underline">
          <Pin className="size-3 shrink-0" /> {text}
        </button>
      ) : (
        <p className="text-center text-xs text-muted">{text}</p>
      )}
    </div>
  );
}

/** Under one of the reader's messages the server refused: that it was not sent, with the ways to send it again or throw it away. */
function SendFailed({ message, onAction }: Pick<MessageItemProps, "message" | "onAction">) {
  const { t } = useLocale();
  return (
    <div className="mt-0.5 flex items-center gap-2 pe-1 text-[0.6875rem]" role="alert">
      <span className="flex items-center gap-1 text-danger">
        <CircleExclamation className="size-3" /> {t("messages.sendFailed")}
      </span>
      <button type="button" onClick={() => onAction("retrySend", message)} className="font-medium text-accent hover:underline">
        {t("messages.sendRetry")}
      </button>
      <button type="button" onClick={() => onAction("discardSend", message)} className="text-muted hover:underline">
        {t("messages.sendDiscard")}
      </button>
    </div>
  );
}

/** How far one of the reader's messages got, as Telegram's ticks: on its way, sent, seen by someone else. */
type SendStatus = "sending" | "sent" | "read";

const STATUS_ICONS = { sending: Clock, sent: Check, read: CheckDouble } as const;
const STATUS_LABELS = { sending: "messages.sending", sent: "messages.sent", read: "messages.seen" } as const;

/** The tick at the end of a message's time. `copy`: the unseen copy that keeps the time its room, not read out. */
function SendStatusIcon({ status, copy }: { status: SendStatus; copy: boolean }) {
  const { t } = useLocale();
  const Icon = STATUS_ICONS[status];
  const icon = <Icon aria-hidden className={status === "sending" ? "size-3" : "size-3.5"} />;
  if (copy) return icon;
  const label = t(STATUS_LABELS[status]);
  return (
    <span data-status={status} role={status === "sending" ? "status" : "img"} aria-label={label} title={label} className="flex">
      {icon}
    </span>
  );
}

/** The time's line (pinned, edited, when, the tick), wherever it is drawn. */
const META = "inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs leading-4 select-none";

/** A plain button of a row's actions, as it stands in before the row is pointed at. */
/** How many of those who have seen a message show by their faces under it; the others are counted. */
const SEEN_FACES = 5;
const ACTION_BUTTON = "flex size-7 items-center justify-center rounded-full text-muted outline-none hover:bg-default focus-visible:ring-2 focus-visible:ring-focus";

/**
 * One message: its bubble (or large emoji), what it answers, its files and reactions, and the actions under the pointer
 * (🙂 for Telegram's reaction strip, reply, ⋯ for the menu). The actions are plain buttons until the row is pointed at
 * or focused, and only then get their tooltips, the strip and the menu: a long conversation has thousands of rows, and
 * those are most of what a row costs to draw. As on Telegram, a right click (or the keyboard's menu key) opens the
 * message's menu with the strip over it, and a double click answers it. On a touch screen, as Telegram Web's: a tap on
 * the message (not on what answers a tap itself: a link, a picture, a reaction) opens its menu, and a long touch starts
 * selecting messages with it.
 */
export const MessageItem = memo(function MessageItem(props: MessageItemProps) {
  const { message, members, isGroup, rules = OPEN_RULES, myId, me, popReactions, startsGroup, endsGroup, seenBy, now } = props;
  const { onAction, onReact, onShowReactions, onOpenMenu, onReactionMenu, onJumpTo, onVote, onAddPollOption, onShowPollVotes } = props;
  const { selecting = false, selected = false, onToggleSelect } = props;
  const { t, locale } = useLocale();
  const [actionsOpen, setActionsOpen] = useState(false);
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [armed, setArmed] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  // The action focused when the row was armed by the keyboard: its full version takes the focus over.
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!armed || refocus.current === null) return;
    row.current?.querySelector<HTMLElement>(`[data-action="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [armed]);
  // How the last press was made: a double click answers only with a mouse.
  const pointerType = useRef("mouse");
  const outbox = useOutboxStatus(isUnconfirmed(message) ? message.clientMessageId : null);
  /** A long touch: selecting starts with this one (the click that ends the touch is not a toggle of it). */
  const holdSelect = () => {
    if (isUnconfirmed(message) || message.kind === "System" || !onToggleSelect) return;
    swallowNextClick();
    onToggleSelect(message, false);
  };
  // A long touch on a reaction's chip is the chip's: who chose it.
  const longPress = useLongPress(({ target }) => {
    if (!target.closest("[data-reaction]")) holdSelect();
  });
  // Whether Shift was held for the click being handled: a click on the checkbox reaches it as a change, without it.
  const rangeClick = useRef(false);

  if (message.kind === "System") return <SystemLine message={message} members={members} myId={myId} onJumpTo={onJumpTo} selecting={selecting} />;

  const mine = message.senderId === myId;
  // Not yet the server's (on its way, or refused): its temporary id must never reach the server, so it has no actions.
  const unconfirmed = isUnconfirmed(message);
  const sender = members.find((member) => member.userId === message.senderId);
  const time = clockTime(message.sentAt, locale);
  const poll = message.kind === "Poll" && !message.isRecalled ? message.poll : null;
  const big = !message.isRecalled && !poll && message.attachments.length === 0 && isEmojiOnly(message.content);
  const myReaction = myReactionOf(message, myId);
  const menu = armed ? messageMenuEntries(message, { ...rules, members, me, myId, isGroup, now }, t) : [];
  // In a dissolved group nothing is written: no reacting (the chips only list who chose them), no answering. Where the
  // group does not let the reader react, only their own reaction can be taken back, by its chip.
  const canReact = !message.isRecalled && !rules.readOnly && rules.canReact;
  const canReply = !message.isRecalled && rules.canSend;

  /** Whether an event is from the row itself, not from a popover of its own (whose events come through React). */
  const own = (event: MouseEvent) => (event.currentTarget as Node).contains(event.target as Node);
  const onContextMenu = (event: MouseEvent) => {
    // One on its way has no menu: the browser's own is left.
    if (unconfirmed || !own(event)) return;
    event.preventDefault();
    if (longPress.handled()) return;
    const target = event.target as Element;
    const link = target.closest("a[href]")?.getAttribute("href") ?? undefined;
    // From the keyboard (the menu key, Shift+F10) it opens by what has the focus.
    const fromKeyboard = event.button !== 2 && target === document.activeElement;
    // The browser's own menu of a long touch, before the touch was held long enough: it is that long touch.
    if (pointerType.current !== "mouse" && !fromKeyboard) {
      if (!target.closest("[data-reaction]")) holdSelect();
      return;
    }
    const box = target.getBoundingClientRect();
    const at = fromKeyboard || (event.clientX === 0 && event.clientY === 0)
      ? { x: box.left, y: box.bottom }
      : { x: event.clientX, y: event.clientY };
    onOpenMenu(message, { ...at, link, selection: selectedText(row.current) });
  };
  const onMouseDown = (event: MouseEvent) => {
    // The second press of a double click answers the message: it does not select a word.
    if (event.detail === 2 && own(event) && !(event.target as Element).closest(OWN_CLICKS)) event.preventDefault();
  };
  const onClick = (event: MouseEvent) => {
    // A tap on a touch screen opens the menu, as Telegram Web's (a mouse has its right click).
    if (pointerType.current === "mouse" || unconfirmed || !own(event) || event.defaultPrevented) return;
    if ((event.target as Element).closest(OWN_TAPS) || selectedText(row.current)) return;
    onOpenMenu(message, { x: event.clientX, y: event.clientY });
  };
  const onDoubleClick = (event: MouseEvent) => {
    if (unconfirmed || !canReply || pointerType.current !== "mouse" || !own(event)) return;
    if ((event.target as Element).closest(OWN_CLICKS) || selectedText(row.current)) return;
    onAction("reply", message);
  };

  const actionsClass = `flex shrink-0 items-center self-center opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100 ${
    actionsOpen || reactionsOpen ? "opacity-100" : ""
  } ${mine ? "flex-row-reverse" : ""}`;
  const actions = unconfirmed || selecting ? null : !armed ? (
    <div className={actionsClass}>
      {canReact && (
        <button type="button" data-action="react" aria-label={t("messages.action.react")} className={ACTION_BUTTON}>
          <FaceSmile className="size-4" />
        </button>
      )}
      {canReply && (
        <button type="button" data-action="reply" aria-label={t("messages.action.reply")} className={ACTION_BUTTON} onClick={() => onAction("reply", message)}>
          <ArrowUturnCcwLeft className="size-4" />
        </button>
      )}
      <button type="button" data-action="more" aria-label={t("messages.action.more")} className={ACTION_BUTTON}>
        <Ellipsis className="size-4" />
      </button>
    </div>
  ) : (
    <div className={actionsClass}>
      {canReact && (
        <ReactionPopover
          placement={mine ? "top end" : "top start"}
          myReaction={myReaction}
          only={reactionsLeft(message, myId)}
          onPick={(emoji, source) => onReact(message, emoji, source)}
          onOpenChange={setReactionsOpen}
          trigger={
            <Tooltip delay={400}>
              <Button isIconOnly size="sm" variant="ghost" data-action="react" aria-label={t("messages.action.react")} className="size-7 min-w-7 text-muted">
                <FaceSmile className="size-4" />
              </Button>
              <Tooltip.Content>{t("messages.action.react")}</Tooltip.Content>
            </Tooltip>
          }
        />
      )}
      {canReply && (
        <Tooltip delay={400}>
          <Button isIconOnly size="sm" variant="ghost" data-action="reply" aria-label={t("messages.action.reply")} className="size-7 min-w-7 text-muted" onPress={() => onAction("reply", message)}>
            <ArrowUturnCcwLeft className="size-4" />
          </Button>
          <Tooltip.Content>{t("messages.action.reply")}</Tooltip.Content>
        </Tooltip>
      )}
      <Dropdown onOpenChange={setActionsOpen}>
        <Dropdown.Trigger data-action="more" aria-label={t("messages.action.more")} className={ACTION_BUTTON}>
          <Ellipsis className="size-4" />
        </Dropdown.Trigger>
        <Dropdown.Popover placement={mine ? "top end" : "top start"}>
          <Dropdown.Menu aria-label={t("messages.action.more")} onAction={(key) => runMenuEntry(String(key), message, { onAction, onShowReactions }, t)}>
            {menuItems(menu)}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </div>
  );

  // What the message is drawn as, after Telegram: a bubble (text, files, or anything with a name or "forwarded" at its
  // top), images alone (no background, the time over them), a large emoji, a poll's card, a recalled pill.
  const recalled = message.isRecalled;
  const visual = recalled || poll ? [] : message.attachments.filter((a) => a.kind === "Image" || a.kind === "Video");
  const files = recalled || poll ? [] : message.attachments.filter((a) => a.kind === "Attachment");
  const hasText = !recalled && !poll && !big && !!message.content;
  // As Telegram: no name over a large emoji (as over a sticker), only over a bubble.
  const showName = isGroup && !mine && startsGroup && !recalled && !big;
  // What it answers stays above it, as Messenger's (not inside it, as Telegram's).
  const reply = recalled ? null : message.replyTo;
  // What it answers has been deleted since (auto-deleted): the server says so, with nothing of it.
  const replyRemoved = !recalled && !reply && message.replyRemoved;
  const forwarded = message.isForwarded && !recalled;
  const hasHeader = showName || forwarded;
  const bubbled = !recalled && !poll && !big && (hasText || files.length > 0 || hasHeader);
  // Pictures with nothing under them carry the time over their corner (a video's controls are there: its time goes under it).
  const timeOnMedia = !hasText && files.length === 0 && visual.length > 0 && visual.every((a) => a.kind === "Image");
  // The last of a run has the tail, when its foot is the bubble's colour (not a picture).
  const tail = bubbled && endsGroup && !timeOnMedia;
  const side = mine ? "out" : "in";
  // The reader's own: on its way (a clock), refused (said under it), sent (✓), or seen by someone else (✓✓).
  const status: SendStatus | "failed" | null = !mine
    ? null
    : unconfirmed
      ? outbox === "failed" ? "failed" : "sending"
      : readersOf(message, members).length > 0 ? "read" : "sent";

  // As Telegram: in a text bubble the reactions go inside it, under the text, with the time at the end of their line;
  // a message without text (images alone, large emoji, a poll) has them under it, on the conversation's background.
  const textBubble = hasText;
  const hasReactions = !recalled && message.reactions.length > 0;
  const reactionChips = (place: "mine" | "theirs" | "outside", className: string, children?: ReactNode) => (
    <ReactionChips
      messageId={message.id}
      reactions={message.reactions}
      members={members}
      myId={myId}
      me={me}
      place={place}
      pop={popReactions}
      disabled={unconfirmed}
      readOnly={rules.readOnly}
      onlyTakeBack={!rules.canReact}
      onToggle={(emoji) => onReact(message, emoji === myReaction ? null : emoji)}
      onMenu={(emoji, chip) => onReactionMenu(message, emoji, chip)}
      className={className}
    >
      {children}
    </ReactionChips>
  );
  /**
   * Pinned, edited, when, and how far the reader's own got. `copy`: the unseen copy that ends the text, keeping the
   * time its room (nothing in it is read out or named).
   */
  const metaParts = (copy = false) => (
    <>
      {message.pinnedAt &&
        (copy ? (
          <Pin aria-hidden className="size-3" />
        ) : (
          <span title={t("messages.pinned")} aria-label={t("messages.pinned")} role="img" className="flex">
            <Pin aria-hidden className="size-3" />
          </span>
        ))}
      {message.editedAt && <span>{t("messages.editedShort")}</span>}
      <span>{time}</span>
      {status && status !== "failed" && <SendStatusIcon status={status} copy={copy} />}
    </>
  );
  /** The time on a pill: over a picture, or (`onPage`) on the conversation's background, beside a large emoji. */
  const metaPill = (className: string, onPage = false) => (
    <span data-testid="time-pill" data-on-page={onPage || undefined} className={`bubble-time-pill ${META} h-5 rounded-full px-1.5 ${className}`}>
      {metaParts()}
    </span>
  );

  /** At a bubble's top: in a group, who wrote it (first of their run); that it was forwarded. */
  const header = hasHeader && (
    <div className="flex min-w-0 flex-col gap-0.5 px-1.5 pt-1.5">
      {showName && (
        <span data-testid="sender-name" style={peerStyle(message.senderId)} className="truncate px-1 text-sm font-semibold leading-5 text-(--peer)">
          {sender?.fullName ?? t("messages.deletedAccount")}
        </span>
      )}
      {forwarded && (
        <span data-testid="forwarded" className="flex items-center gap-1 px-1 text-[0.8125rem] font-medium leading-5 text-(--bubble-accent)">
          <ArrowShapeTurnUpRight aria-hidden className="size-3.5 shrink-0" /> {t("messages.forwardedLabel")}
        </span>
      )}
    </div>
  );

  /** The bubble's corners: its side, and its place in the run (see .bubble in globals.css). */
  const shape = { "data-side": side, "data-first": startsGroup || undefined, "data-last": endsGroup || undefined };

  let body: ReactNode;
  if (recalled) {
    body = (
      <div title={time} className="rounded-2xl border border-separator px-3 py-1.5 text-sm italic text-muted">
        {recalledText(message, members, myId, t)}
      </div>
    );
  } else if (poll) {
    body = (
      <div title={time} className="flex max-w-full flex-col items-end gap-0.5">
        <PollCard
          message={message}
          members={members}
          myId={myId}
          now={now}
          readOnly={rules.readOnly}
          onVote={onVote}
          onAddOption={onAddPollOption}
          onShowVotes={onShowPollVotes}
        />
        <span data-testid="meta" className={`${META} px-1 text-muted`}>{metaParts()}</span>
      </div>
    );
  } else if (big) {
    body = (
      <div className={`flex max-w-full flex-col gap-1 ${mine ? "items-end" : "items-start"}`}>
        {hasHeader && (
          <div data-bubble {...shape} data-fill="" className="bubble max-w-full pb-1.5">
            {header}
          </div>
        )}
        <div className="flex items-end gap-1.5">
          <div title={time} className="text-4xl leading-tight">{message.content}</div>
          {metaPill("mb-1", true)}
        </div>
      </div>
    );
  } else if (!bubbled) {
    // Images (or videos) alone: no background, the corners of the run, the time over the last picture's corner.
    body = (
      <div className={`flex max-w-full flex-col gap-1 ${mine ? "items-end" : "items-start"}`}>
        <div data-bubble {...shape} title={time} className="bubble relative max-w-full overflow-hidden">
          <ChatAttachments attachments={visual} messageId={message.id} mine={mine} flush />
          {timeOnMedia && metaPill("pointer-events-none absolute end-1.5 bottom-1.5")}
        </div>
        {!timeOnMedia && metaPill("", true)}
      </div>
    );
  } else {
    const above = hasHeader || visual.length > 0 || files.length > 0;
    body = (
      <div
        data-bubble
        {...shape}
        data-fill=""
        data-tail={tail || undefined}
        title={time}
        className={`bubble relative min-w-0 max-w-full ${visual.length > 0 ? "w-min min-w-[min(100%,12rem)]" : ""}`}
      >
        {header}
        {visual.length > 0 && (
          <div className={`relative overflow-hidden ${hasHeader ? "mt-1" : "bubble-media-top"} ${timeOnMedia ? "bubble-media-bottom" : ""}`}>
            <ChatAttachments attachments={visual} messageId={message.id} mine={mine} flush />
            {timeOnMedia && metaPill("pointer-events-none absolute end-1.5 bottom-1.5")}
          </div>
        )}
        {files.length > 0 && (
          <div className="px-1.5 pt-1.5">
            <ChatAttachments attachments={files} messageId={message.id} mine={mine} inBubble />
          </div>
        )}
        {hasText && (
          <div data-testid="bubble-text" className={`whitespace-pre-wrap break-words ps-2.5 pe-2 pb-1.5 text-[0.9375rem] leading-[1.35] ${above ? "pt-1" : "pt-1.5"}`}>
            {richText(message.content, {
              // Mentions count in groups only (the server keeps none elsewhere).
              mentions: isGroup ? message.mentions : null,
              renderMention: (mention, children, key) => (
                <MessageMention
                  key={key}
                  mention={mention}
                  name={message.content.slice(mention.offset + 1, mention.offset + mention.length)}
                  member={members.find((member) => member.userId === mention.userId)}
                  myId={myId}
                  highlight={!mine && mentionsReader(mention, myId)}
                >
                  {children}
                </MessageMention>
              ),
            })}
            {hasReactions ? (
              reactionChips(mine ? "mine" : "theirs", "mt-1.5 whitespace-normal", (
                <span data-testid="meta" className={`${META} ms-auto self-end ps-1.5 text-(--bubble-meta)`}>{metaParts()}</span>
              ))
            ) : (
              <span aria-hidden className={`bubble-meta-spacer ${META} ms-2`}>{metaParts(true)}</span>
            )}
          </div>
        )}
        {hasText && !hasReactions && (
          <span data-testid="meta" className={`${META} absolute end-2 bottom-1.5 text-(--bubble-meta)`}>{metaParts()}</span>
        )}
        {!hasText && !timeOnMedia && (
          <div className="flex justify-end px-2 pt-1 pb-1.5">
            <span data-testid="meta" className={`${META} text-(--bubble-meta)`}>{metaParts()}</span>
          </div>
        )}
        <span aria-hidden className="bubble-tail" />
      </div>
    );
  }

  return (
    <div
      ref={row}
      id={`message-${message.id}`}
      data-message-id={message.id}
      data-selected={selected || undefined}
      onPointerEnter={armed || selecting ? undefined : () => setArmed(true)}
      onFocusCapture={
        armed || selecting
          ? undefined
          : (event) => {
              refocus.current = (event.target as HTMLElement).dataset.action ?? null;
              setArmed(true);
            }
      }
      // A row clips what it draws (content-visibility): room under it for the bubble's shadow, and beside the reader's
      // own for its tail (the others' has the room by the avatar). While selecting, room at its start for the checkbox.
      className={`message-row group/message relative flex flex-col pb-0.5 ${mine ? "items-end pe-2.5" : "items-start"} ${startsGroup ? "mt-1.5" : ""} ${
        selecting ? "ps-9" : ""
      }`}
    >
      <div
        inert={selecting || undefined}
        className={`relative flex max-w-full items-end gap-2 ${mine ? "flex-row-reverse" : ""}`}
        onContextMenu={onContextMenu}
        onPointerDownCapture={(event) => {
          pointerType.current = event.pointerType;
        }}
        onMouseDown={onMouseDown}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        {...longPress.handlers}
      >
        {!mine && (
          // Room for the tail between the avatar and the bubble.
          <span className="me-1.5 flex size-8 shrink-0 items-end">
            {endsGroup && <UserAvatar fullName={sender?.fullName} avatarUrl={sender?.avatarUrl} size="sm" className="size-8" />}
          </span>
        )}

        {/* The message itself: a drag from here selects its text, not messages (see useDragSelect). */}
        <div data-message-content className={`flex min-w-0 max-w-[min(75%,36rem)] flex-col gap-1 ${mine ? "items-end" : "items-start"}`}>
          {reply?.isHidden || replyRemoved ? (
            // What it answers is from before the reader joined a group hiding its history, or no longer exists: nothing
            // of it, nowhere to go.
            <p
              data-testid={replyRemoved ? "reply-removed" : "reply-hidden"}
              className={`max-w-full rounded-[15px] border border-separator px-3 py-1.5 text-xs italic text-muted ${
                mine ? "rounded-br-[5px]" : "rounded-bl-[5px]"
              }`}
            >
              {t(replyRemoved ? "messages.autoDelete.replyRemoved" : "messages.history.replyHidden")}
            </p>
          ) : reply && (
            // Messenger's: what it answers in a block of its own over the bubble, cornered as one of its run.
            <button
              type="button"
              onClick={() => onJumpTo(reply.id)}
              className={`max-w-full rounded-[15px] border border-separator px-3 py-1.5 text-left text-xs text-muted outline-none hover:bg-default focus-visible:ring-2 focus-visible:ring-focus ${
                mine ? "rounded-br-[5px]" : "rounded-bl-[5px]"
              }`}
            >
              <span className="block font-medium">
                {t("messages.replyingTo").replace("{name}", memberName(reply.senderId, members, myId, t))}
              </span>
              <span className="line-clamp-2 italic">
                {reply.isRecalled ? t("messages.recalled") : reply.content || attachmentsLabel(reply.attachmentKinds, t)}
              </span>
            </button>
          )}
          {body}
          {!textBubble && hasReactions && (
            <div className={`flex max-w-full items-center gap-1 ${mine ? "flex-row-reverse" : ""}`}>
              {reactionChips("outside", mine ? "justify-end" : "")}
            </div>
          )}
        </div>

        {actions}
      </div>

      {status === "failed" && (
        <div inert={selecting || undefined}>
          <SendFailed message={message} onAction={onAction} />
        </div>
      )}
      {seenBy.length > 0 && (
        <div inert={selecting || undefined} className="mt-0.5 flex items-center gap-0.5 pe-1" aria-label={t("messages.seenBy").replace("{names}", seenBy.map((m) => m.fullName).join(", "))}>
          {seenBy.slice(0, SEEN_FACES).map((member) => (
            <UserAvatar key={member.userId} fullName={member.fullName} avatarUrl={member.avatarUrl} size="sm" className="size-3.5 text-[0.5rem]" />
          ))}
          {/* The rest, counted (the full list is in the message's menu: who has seen it). */}
          {seenBy.length > SEEN_FACES && (
            <span aria-hidden className="ms-0.5 text-[0.625rem] leading-none text-muted">+{seenBy.length - SEEN_FACES}</span>
          )}
        </div>
      )}

      {selecting && !unconfirmed && (
        // Telegram's: the whole row toggles, over everything in it (tinted while selected), the checkbox at its start for
        // the keyboard and screen readers.
        <div
          data-testid="select-row"
          className={`absolute inset-0 z-10 cursor-pointer rounded-lg transition-colors ${selected ? "bg-accent/10" : "hover:bg-foreground/[0.03]"}`}
          onClickCapture={(event) => {
            rangeClick.current = event.shiftKey;
          }}
          onClick={(event) => {
            if ((event.target as Element).closest("[data-select-box]")) return;
            event.preventDefault();
            onToggleSelect?.(message, event.shiftKey);
          }}
          onMouseDown={(event) => {
            // A Shift+click selects messages, not the text between them.
            if (event.shiftKey) event.preventDefault();
          }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <span data-select-box className="absolute start-1.5 top-1/2 flex -translate-y-1/2">
            <Checkbox
              aria-label={selectLabel(message, mine, sender, members, myId, t)}
              isSelected={selected}
              onChange={() => {
                onToggleSelect?.(message, rangeClick.current);
                rangeClick.current = false;
              }}
            >
              <Checkbox.Content className="cursor-pointer">
                <Checkbox.Control className="size-5 rounded-full">
                  <Checkbox.Indicator />
                </Checkbox.Control>
              </Checkbox.Content>
            </Checkbox>
          </span>
        </div>
      )}
    </div>
  );
});

/** The name of a message's checkbox: whose it is and what it says, in a few words. */
function selectLabel(
  message: ChatMessageDto,
  mine: boolean,
  sender: ConversationMemberDto | undefined,
  members: ConversationMemberDto[],
  myId: number | undefined,
  t: (key: string) => string,
): string {
  const name = mine ? t("messages.you") : sender?.fullName ?? t("messages.deletedAccount");
  let text: string;
  if (message.isRecalled) text = recalledText(message, members, myId, t);
  else text = message.content.trim() || attachmentsLabel(message.attachments.map((a) => a.kind), t);
  if (text.length > 80) text = `${text.slice(0, 80)}…`;
  return t("messages.select.messageLabel").replace("{name}", name).replace("{text}", text);
}
