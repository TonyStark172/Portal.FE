"use client";

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type WheelEvent } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "react-aria-components/Dialog";
import { Popover } from "react-aria-components/Popover";
import { Toolbar } from "react-aria-components/Toolbar";
import { Description, Label, Menu, toast } from "@heroui/react";
import {
  ArrowShapeTurnUpRight,
  ArrowUturnCcwLeft,
  CheckDouble,
  ChevronDown,
  CircleCheck,
  CircleStop,
  Copy,
  Flame,
  Heart,
  Link,
  Pencil,
  Pin,
  PinSlash,
  TrashBin,
} from "@gravity-ui/icons";
import type { ChatMessageDto, ConversationDto, ConversationMemberDto, ConversationRole } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { expiryOf, remainingLabel } from "../lib/autoDelete";
import { canRecallOthers, groupPermissions, isDissolved, isManager } from "../lib/groupRoles";
import { isUnconfirmed } from "../lib/messagePages";
import { givenName } from "../lib/messageText";
import { pollIsOver } from "../lib/pollTime";
import { MAX_DISTINCT_REACTIONS, reactionTotal, reactionsLeft, readersOf, stripReactions } from "../lib/reactions";
import { EmojiPickerPanel } from "./EmojiPopover";

/** The same window as Portal.BE's ConversationRules.EditWindow. */
export const EDIT_WINDOW_MS = 15 * 60_000;

/**
 * Whether the reader may still edit a message: their own text or files (not a poll or a group line), not recalled, within
 * the window, and one the server has (not still on its way).
 */
export const canEditMessage = (message: ChatMessageDto, myId: number | undefined, now: number) =>
  !isUnconfirmed(message)
  && message.senderId === myId
  && message.kind !== "Poll"
  && message.kind !== "System"
  && !message.isRecalled
  && now - new Date(message.sentAt).getTime() < EDIT_WINDOW_MS;

/**
 * What can be done to a message; "select" starts selecting messages with it (see selection); the last two only to one
 * of the reader's own the server refused (see outbox).
 */
export type MessageAction =
  | "reply" | "edit" | "forward" | "copy" | "pin" | "unpin" | "recall" | "hide" | "select" | "closePoll" | "retrySend" | "discardSend";

/** The tab the list of who reacted opens on: who has seen it (groups), everyone who reacted, or one emoji. */
export type ReactionsTab = "seen" | "all" | (string & {});

/** A menu's own entries besides the actions: who reacted or saw it, and copying a part of it. */
type MenuKey = MessageAction | "reactors" | "readers" | "seenDirect" | "copySelection" | "copyLink";

type MenuEntry = {
  id: MenuKey;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  /** Faces at the end of the entry (who reacted or saw it). */
  faces?: Pick<ConversationMemberDto, "userId" | "fullName" | "avatarUrl">[];
  /** A second line under the label (when the message deletes itself). */
  description?: ReactNode;
};

/**
 * What the reader may do to the messages of a conversation, from their role in it and what the group lets its members
 * do (see groupPermissions). The server decides; this only says what to offer.
 */
export type MessageRules = {
  /**
   * The reader's role in the group (null in a direct conversation): the leader may recall anyone's message, a deputy a
   * member's, and either may end anyone's poll.
   */
  myRole: ConversationRole | null;
  /** May answer (reply): they can send something here (a text, a file of some kind, a poll); nobody in a dissolved group. */
  canSend: boolean;
  /** May pin and unpin: the leader and deputies, members when the group lets them. */
  canPin: boolean;
  /**
   * May react: the leader and deputies, members when the group lets them. Without it a reaction of the reader's own can
   * still be taken back (by its chip), as the server allows.
   */
  canReact: boolean;
  /** A dissolved group, history only: nothing can be written (no reacting, voting, editing, recalling, pinning). */
  readOnly: boolean;
};

/** A direct conversation's, and any conversation's until it is known: everything is offered, the server decides. */
export const OPEN_RULES: MessageRules = { myRole: null, canSend: true, canPin: true, canReact: true, readOnly: false };

/** The rules of the messages of `conversation`. */
export function messageRules(
  conversation: Pick<ConversationDto, "isGroup" | "myRole" | "memberPermissions" | "dissolvedAt"> | undefined,
): MessageRules {
  if (!conversation?.isGroup) return OPEN_RULES;
  const can = groupPermissions(conversation);
  return { myRole: conversation.myRole, canSend: can.send, canPin: can.pin, canReact: can.react, readOnly: isDissolved(conversation) };
}

/** What a message's menu needs to know besides the message. */
export type MessageMenuContext = MessageRules & {
  members: ConversationMemberDto[];
  /** The reader as a member: their face when they reacted. */
  me: ConversationMemberDto | undefined;
  myId: number | undefined;
  isGroup: boolean;
  now: number;
};

/**
 * Whether the reader may recall a message for everyone: their own (not in a dissolved group), or, as the group's leader
 * or a deputy, someone else's they outrank (see canRecallOthers; a writer no longer in the group counts as a member).
 */
export function canRecallMessage(message: ChatMessageDto, { members, myId, myRole, readOnly }: MessageMenuContext): boolean {
  if (readOnly || message.isRecalled || message.kind === "System" || isUnconfirmed(message)) return false;
  if (message.senderId === myId) return true;
  if (myRole === null) return false;
  return canRecallOthers(myRole, members.find((member) => member.userId === message.senderId)?.role);
}

/** What was under the pointer when the menu was asked for: text selected in the message, a link. */
export type MenuExtras = { selection?: string; link?: string };

/**
 * The entries of a message's menu, as Telegram's: reply, forward, pin, copy (what is selected, else all of it; a link
 * pointed at), edit, end a poll, who reacted (a group's: or who saw it; a direct conversation's: that it was seen),
 * recall (one's own, or as the group's leader or a deputy someone else's), select (to act on several at once, as
 * Telegram's "Select"), remove for oneself. A recalled message can only be selected or removed. What the reader's role
 * and the group's rules do not allow is left out (see MessageRules): in a dissolved group only copying, forwarding
 * elsewhere, who reacted, selecting and removing for oneself remain. A message that deletes itself (auto-delete) says
 * when under the last entry, removing it, as Telegram's: "🔥 Deletes in 6 days".
 */
export function messageMenuEntries(
  message: ChatMessageDto,
  context: MessageMenuContext,
  t: (key: string) => string,
  { selection, link }: MenuExtras = {},
): MenuEntry[] {
  const { members, me, myId, isGroup, myRole, canSend, canPin, readOnly, now } = context;
  const expiry = isUnconfirmed(message) ? null : expiryOf(message);
  const hide: MenuEntry = {
    id: "hide",
    label: t("messages.action.hide"),
    icon: <TrashBin className="size-4" />,
    danger: true,
    description: expiry !== null && (
      <span className="flex items-center gap-1" data-testid="auto-delete-remaining">
        <Flame aria-hidden className="size-3 shrink-0" />
        {t("messages.autoDelete.remaining").replace("{time}", remainingLabel(expiry - now, t))}
      </span>
    ),
  };
  const select: MenuEntry = { id: "select", label: t("messages.select.action"), icon: <CircleCheck className="size-4" /> };
  if (message.isRecalled) return [select, hide];
  const mine = message.senderId === myId;
  const poll = message.kind === "Poll" ? message.poll : null;
  const entries: MenuEntry[] = [];
  if (canSend) entries.push({ id: "reply", label: t("messages.action.reply"), icon: <ArrowUturnCcwLeft className="size-4" /> });
  if (!poll) entries.push({ id: "forward", label: t("messages.action.forward"), icon: <ArrowShapeTurnUpRight className="size-4" /> });
  if (canPin) {
    entries.push(
      message.pinnedAt
        ? { id: "unpin", label: t("messages.action.unpin"), icon: <PinSlash className="size-4" /> }
        : { id: "pin", label: t("messages.action.pin"), icon: <Pin className="size-4" /> },
    );
  }
  if (selection) entries.push({ id: "copySelection", label: t("messages.action.copySelection"), icon: <Copy className="size-4" /> });
  else if (message.content) entries.push({ id: "copy", label: t("messages.action.copy"), icon: <Copy className="size-4" /> });
  if (link) entries.push({ id: "copyLink", label: t("messages.action.copyLink"), icon: <Link className="size-4" /> });
  if (!readOnly && canEditMessage(message, myId, now)) {
    entries.push({ id: "edit", label: t("messages.action.edit"), icon: <Pencil className="size-4" /> });
  }
  if (!readOnly && poll && !pollIsOver(poll, now) && (mine || (isGroup && isManager(myRole)))) {
    entries.push({ id: "closePoll", label: t("messages.poll.close"), icon: <CircleStop className="size-4" /> });
  }

  const total = reactionTotal(message.reactions);
  if (isGroup && total > 0) {
    const ids = message.reactions.flatMap((reaction) => reaction.userIds);
    const people = ids.map((id) => (id === myId ? me : members.find((member) => member.userId === id)));
    const faces = people.filter((person) => person !== undefined);
    const label = total === 1
      ? ids[0] === myId ? t("messages.you") : givenName(people[0]?.fullName ?? t("messages.someone"))
      : t("messages.reactedCount").replace("{count}", String(total));
    entries.push({ id: "reactors", label, icon: <Heart className="size-4" />, faces });
  } else if (isGroup) {
    const readers = readersOf(message, members);
    if (readers.length > 0) {
      const label = readers.length === 1 ? givenName(readers[0].fullName) : t("messages.seenCount").replace("{count}", String(readers.length));
      entries.push({ id: "readers", label, icon: <CheckDouble className="size-4" />, faces: readers });
    }
  } else if (mine && readersOf(message, members).length > 0) {
    entries.push({ id: "seenDirect", label: t("messages.seen"), icon: <CheckDouble className="size-4" /> });
  }

  if (canRecallMessage(message, context)) {
    entries.push({ id: "recall", label: t("messages.action.recall"), icon: <ArrowUturnCcwLeft className="size-4" />, danger: true });
  }
  entries.push(select, hide);
  return entries;
}

/** The entries as items of a Menu (or a Dropdown's menu). */
export function menuItems(entries: MenuEntry[]) {
  return entries.map((entry) => (
    <Menu.Item key={entry.id} id={entry.id} textValue={entry.label} variant={entry.danger ? "danger" : undefined}>
      {entry.icon}
      {entry.description ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <Label>{entry.label}</Label>
          <Description className="text-xs text-muted">{entry.description}</Description>
        </span>
      ) : (
        <Label className={entry.faces ? "flex-1" : undefined}>{entry.label}</Label>
      )}
      {entry.faces && entry.faces.length > 0 && (
        <span aria-hidden className="ms-auto flex shrink-0 items-center">
          {entry.faces.slice(0, 3).map((person, index) => (
            <UserAvatar
              key={person.userId}
              fullName={person.fullName}
              avatarUrl={person.avatarUrl}
              size="sm"
              className={`size-[22px] text-[0.5625rem] ring-2 ring-overlay ${index > 0 ? "-ms-1.5" : ""}`}
            />
          ))}
        </span>
      )}
    </Menu.Item>
  ));
}

/** What a menu's entry does, once picked. */
export function runMenuEntry(
  key: string,
  message: ChatMessageDto,
  handlers: {
    onAction: (action: MessageAction, message: ChatMessageDto) => void;
    onShowReactions: (message: ChatMessageDto, tab?: ReactionsTab) => void;
  },
  t: (key: string) => string,
  { selection, link }: MenuExtras = {},
) {
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success(t("messages.copied")));
  switch (key as MenuKey) {
    case "reactors":
      handlers.onShowReactions(message, "all");
      break;
    case "readers":
      handlers.onShowReactions(message, "seen");
      break;
    case "seenDirect":
      break;
    case "copySelection":
      if (selection) copy(selection);
      break;
    case "copyLink":
      if (link) copy(link);
      break;
    default:
      handlers.onAction(key as MessageAction, message);
  }
}

/** Wheel turns move the strip sideways, as Telegram's. */
const scrollSideways = (event: WheelEvent<HTMLElement>) => {
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
};

/**
 * Telegram's reaction strip: the reader's top reactions in a row of round cells (seven in view, the eighth peeking, more
 * by scrolling), and a round button at its end that opens the full choice. The reader's own is marked; picking it again
 * takes it back (null). The cells are a toolbar: one Tab stop, the arrow keys go along it.
 */
export function ReactionStrip({ myReaction, only = null, onPick, onExpand, className = "" }: {
  myReaction: string | null;
  /**
   * When the message carries the most kinds of emoji, the only ones left (those on it, see reactionsLeft): the strip offers
   * just these, with no way to the full choice, as Telegram's at `reactions_uniq_max`.
   */
  only?: string[] | null;
  /** The emoji picked (null: the reader's own picked again) and the cell it was picked from, for its flight. */
  onPick: (emoji: string | null, source: Element) => void;
  onExpand: () => void;
  className?: string;
}) {
  const { t } = useLocale();
  // In the order it opened with: picks while it is open do not move the cells under the pointer.
  const [emojis] = useState(() => only ?? stripReactions(myReaction));
  return (
    <Toolbar
      aria-label={only ? `${t("messages.action.react")} — ${t("messages.reactionsFull").replace("{n}", String(MAX_DISTINCT_REACTIONS))}` : t("messages.action.react")}
      className={`flex h-12 max-w-[calc(100vw-1rem)] items-center rounded-full p-1 ${className}`}
    >
      <div
        className={`reaction-strip flex min-w-0 shrink overflow-x-auto overscroll-contain rounded-full ${only ? "max-w-[18.5rem]" : "w-[18.5rem]"}`}
        onWheel={scrollSideways}
      >
        {emojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={t("messages.reactWith").replace("{emoji}", emoji)}
            aria-pressed={emoji === myReaction}
            onClick={(event) => onPick(emoji === myReaction ? null : emoji, event.currentTarget.firstElementChild ?? event.currentTarget)}
            className="group/cell flex size-10 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus aria-pressed:bg-accent-soft"
          >
            <span className="text-[1.75rem] leading-none transition-transform group-hover/cell:scale-115 motion-reduce:transition-none">{emoji}</span>
          </button>
        ))}
      </div>
      {!only && (
        <button
          type="button"
          aria-label={t("messages.moreReactions")}
          onClick={onExpand}
          className="ms-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-default text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
        >
          <ChevronDown className="size-4" />
        </button>
      )}
    </Toolbar>
  );
}

/** Every emoji to react with, searchable: what the strip's round button opens in its place. */
export function ReactionGrid({ myReaction, onPick }: { myReaction: string | null; onPick: (emoji: string | null, source: Element | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box}>
      <EmojiPickerPanel
        onPick={(emoji) => onPick(emoji === myReaction ? null : emoji, box.current?.querySelector("[data-active]") ?? null)}
      />
    </div>
  );
}

/** The room kept between the menu (and its strip) and the window's edges, and between the strip and the entries. */
const EDGE = 8;
const STRIP_GAP = 8;

/**
 * Puts the strip over the entries (`menu`, whose top-left corner is at the point asked for, or whose foot is when the
 * menu opened upwards for lack of room): just above them, or just under them when it would leave the window at the
 * top; along them from their start, moved in when it would leave the window at a side. Measured without transforms
 * (the menu grows in), from the point and the menu's size.
 */
function placeStrip(strip: HTMLElement, menu: HTMLElement, at: { x: number; y: number }) {
  const placement = menu.closest<HTMLElement>("[data-placement]")?.dataset.placement ?? "bottom";
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const left = Math.max(EDGE, Math.min(at.x, innerWidth - EDGE - width));
  const top = placement.startsWith("top") ? at.y - height : at.y;
  const below = top - STRIP_GAP - strip.offsetHeight < EDGE;
  strip.style.bottom = "auto";
  strip.style.top = `${below ? height + STRIP_GAP : -(strip.offsetHeight + STRIP_GAP)}px`;
  strip.style.left = `${Math.max(EDGE - left, Math.min(0, innerWidth - EDGE - strip.offsetWidth - left))}px`;
  strip.dataset.side = below ? "below" : "above";
}

/** Where a message's menu was asked for: the message, the point, and what was under it. */
export type MenuTarget = { messageId: number; x: number; y: number } & MenuExtras;

/**
 * A message's menu at a point (a right click, a long touch, the keyboard's menu key), as Telegram's: the entries with
 * their top-left corner at the point, the reaction strip floating just above them (under them near the window's top),
 * its round button turning both into the full choice of emoji. Esc or a click outside
 * closes it; the entries go by the arrow keys, Tab goes between them and the strip.
 */
export function MessageContextMenu({ target, message, context, onReact, onAction, onShowReactions, onClose }: {
  target: MenuTarget | null;
  /** The message, as it is now (null once it is gone). */
  message: ChatMessageDto | null;
  context: MessageMenuContext;
  onReact: (message: ChatMessageDto, emoji: string | null, source: Element | null) => void;
  onAction: (action: MessageAction, message: ChatMessageDto) => void;
  onShowReactions: (message: ChatMessageDto, tab?: ReactionsTab) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const anchor = useRef<HTMLDivElement>(null);
  const stripBox = useRef<HTMLDivElement>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  // What it was opened for stays drawn while it closes.
  const [shown, setShown] = useState<{ target: MenuTarget; message: ChatMessageDto; expanded: boolean } | null>(null);
  const isOpen = target !== null && message !== null;
  if (isOpen && (shown?.target !== target || shown.message !== message)) {
    setShown({ target, message, expanded: shown?.target === target ? shown.expanded : false });
  }
  // Once the menu is placed (in the popover's own layout effect, so again on the next frame), the strip is put by it.
  useLayoutEffect(() => {
    if (!shown || shown.expanded) return;
    const place = () => {
      if (stripBox.current && menuBox.current) placeStrip(stripBox.current, menuBox.current, shown.target);
    };
    place();
    const frame = requestAnimationFrame(place);
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  if (!shown) return null;

  const current = shown.message;
  const myReaction = context.myId === undefined
    ? null
    : current.reactions.find((reaction) => reaction.userIds.includes(context.myId!))?.emoji ?? null;
  // Nothing is written to a dissolved group, nor reacted where the group does not let the reader: no strip, only the
  // entries that read.
  const canReact = !current.isRecalled && current.kind !== "System" && !context.readOnly && context.canReact;
  const pick = (emoji: string | null, source: Element | null) => {
    onReact(current, emoji, source);
    onClose();
  };
  const entries = messageMenuEntries(current, context, t, shown.target);

  return (
    <>
      {createPortal(
        <div ref={anchor} aria-hidden style={{ position: "fixed", left: shown.target.x, top: shown.target.y, width: 0, height: 0, pointerEvents: "none" }} />,
        document.body,
      )}
      <Popover
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        triggerRef={anchor as RefObject<Element | null>}
        placement="bottom start"
        offset={0}
        containerPadding={8}
        className="message-menu outline-none"
      >
        <Dialog aria-label={t("messages.menu")} className="relative outline-none" data-testid="message-menu">
          {shown.expanded ? (
            <div className="overflow-hidden rounded-3xl bg-overlay shadow-overlay">
              <ReactionGrid myReaction={myReaction} onPick={pick} />
            </div>
          ) : (
            <>
              {canReact && (
                // Before the entries, for Tab; drawn over them (see placeStrip).
                <div ref={stripBox} className="absolute start-0 bottom-full mb-2 w-max">
                  <ReactionStrip
                    myReaction={myReaction}
                    only={reactionsLeft(current, context.myId)}
                    onPick={pick}
                    onExpand={() => setShown({ ...shown, expanded: true })}
                    className="bg-overlay shadow-overlay"
                  />
                </div>
              )}
              <div ref={menuBox} className="dropdown__popover min-w-56">
                <Menu
                  aria-label={t("messages.action.more")}
                  autoFocus="first"
                  className="p-1.5"
                  onAction={(key) => {
                    onClose();
                    runMenuEntry(String(key), current, { onAction, onShowReactions }, t, shown.target);
                  }}
                >
                  {menuItems(entries)}
                </Menu>
              </div>
            </>
          )}
        </Dialog>
      </Popover>
    </>
  );
}
