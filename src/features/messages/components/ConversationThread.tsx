"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject, type UIEvent } from "react";
import { useStore } from "react-redux";
import { Dialog } from "react-aria-components/Dialog";
import { Popover } from "react-aria-components/Popover";
import { Button, Label, Menu, Separator, Skeleton, Tooltip, toast } from "@heroui/react";
import { ArrowDown, ArrowLeft, At, CheckDouble, CircleInfo, FileArrowUp, HeartFill, Magnifier } from "@gravity-ui/icons";
import { useAppDispatch } from "@/core/hooks";
import { useCurrentUser } from "@/features/auth";
import type { RootState } from "@/core/store";
import {
  portalApi,
  useAddChatPollOptionMutation,
  useCloseChatPollMutation,
  useDeleteChatMessagesMutation,
  useGetConversationQuery,
  useGetMyProfileQuery,
  useGetPinnedChatMessagesQuery,
  useHideChatMessageMutation,
  useMarkConversationReadMutation,
  useMarkMentionsSeenMutation,
  useMarkReactionsSeenMutation,
  usePinChatMessageMutation,
  useReactToChatMessageMutation,
  useRecallChatMessageMutation,
  useUnpinChatMessageMutation,
  useVoteChatPollMutation,
  type ChatMessageDto,
  type ConversationDto,
  type ConversationMemberDto,
} from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { pluralKey, useLocale } from "@/shared/i18n";
import { usePresenceClock } from "@/shared/realtime/presence";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { formatUnreadConversations, messagesApi } from "../api";
import { useFileDrop } from "../hooks/useFileDrop";
import { useDragSelect } from "../hooks/useDragSelect";
import { useLongPress } from "../hooks/useLongPress";
import { useReadOnSight } from "../hooks/useReadOnSight";
import { useScrollAnchor } from "../hooks/useScrollAnchor";
import { useSeenOnSight } from "../hooks/useSeenOnSight";
import { useThreadMessages } from "../hooks/useThreadMessages";
import { useUnexpired } from "../hooks/useUnexpired";
import { useTypingUsers } from "../hooks/useTyping";
import { ALL_ALLOWED, groupPermissions, isDissolved, type GroupPermissions } from "../lib/groupRoles";
import { dayKey, dayLabel, GROUP_WINDOW_MS } from "../lib/messageTime";
import { conversationName, givenName, isActiveNow, lastActiveLabel, memberName } from "../lib/messageText";
import { isUnconfirmed } from "../lib/messagePages";
import { withMyReaction, withMyVotes, withReactionsSeen, withReadUpTo } from "../lib/optimistic";
import { discardMessage, retryMessage } from "../lib/outbox";
import { holdReactionFlight } from "../lib/reactionFlight";
import { countReactionUse, myReactionOf, reactionTotal, readersOf } from "../lib/reactions";
import { scrollIntoPlace, scrollToEnd } from "../lib/scrollJump";
import { addToSelection, asRecalled, dragSelection, isSelectable, MAX_SELECTED, NO_SELECTION, pruneSelection, rangeOf, type Selection } from "../lib/selection";
import { countsAsUnread, withMentionsSeen } from "../lib/unreadMentions";
import { ConfirmAction } from "./ConfirmAction";
import { ConversationAvatar } from "./ConversationAvatar";
import { InfoPanel, PinnedPanel, SearchPanel, type SidePanel } from "./ConversationSidePanels";
import { ForwardDialog } from "./ForwardDialog";
import { ChatMediaGallery } from "./MediaGallery";
import { MessageComposer, restrictionOf, type ComposerClosed, type MessageComposerHandle } from "./MessageComposer";
import { canEditMessage, EDIT_WINDOW_MS, MessageItem, type MessageAction } from "./MessageItem";
import { PinnedBar } from "./PinnedBar";
import { canRecallMessage, MessageContextMenu, OPEN_RULES, type MenuExtras, type MenuTarget, type MessageRules, type ReactionsTab } from "./MessageMenu";
import { PollVotesDialog } from "./PollCard";
import { ReactionsDialog } from "./ReactionsDialog";
import { ReactorsMenu, type ChipMenuTarget } from "./ReactorsMenu";
import { SelectionBar } from "./SelectionBar";
import { SharedContentPanel } from "./SharedContentPanel";
import { UnreadBadge } from "./UnreadBadge";

/** Nobody's reading stops at most messages: one array for all of them, so those rows are not drawn again each time. */
const SEEN_BY_NOBODY: ConversationMemberDto[] = [];
/** Nothing to watch for being read. */
const NOTHING_UNREAD: number[] = [];
/** No reactions growing. */
const NO_POPS: ReadonlySet<number> = new Set();
/** A conversation not known yet is taken as open to everything: the server decides. */
const UNKNOWN_CONVERSATION = { isGroup: false, myRole: "Member", memberPermissions: ALL_ALLOWED, dissolvedAt: null } as const;
/** How long the reactions of a message just seen are marked to grow (ms): their animation is shorter. */
const REACTION_POP_MS = 800;

/**
 * The clock a message's row needs: the real one only while it can change what the row shows (its writer may still edit
 * it, or it is a poll with a deadline). Every other row gets a clock that never ticks, so the thousands of rows of a
 * long conversation are not drawn again twice a minute.
 */
function rowClock(message: ChatMessageDto, now: number): number {
  if (message.poll?.endsAt) return now;
  return now - new Date(message.sentAt).getTime() < EDIT_WINDOW_MS ? now : Number.POSITIVE_INFINITY;
}

/** A smooth scroll, or a jump for readers who asked their system for less motion. */
const smoothUnlessReduced = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

/** How far from the latest message (px) the reader has to be for the way down to it to be offered (Telegram's 300). */
const GO_DOWN_THRESHOLD = 300;
/**
 * Where the first unread message lands when the way down takes the reader to it (px under the top of the view): below
 * the day's label and the "New messages" line above it.
 */
const UNREAD_TOP_MARGIN = 72;
/** The thread's corner buttons (the way down, the heart): Telegram's 48px circles on the surface, with its shadow. */
const CORNER_BUTTON =
  "relative size-12 min-w-12 overflow-visible rounded-full bg-surface text-foreground shadow-[0_1px_8px_1px_rgb(0_0_0/0.12)] "
  + "after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:transition-colors hover:after:bg-foreground/[0.06]";

/** How long a message a jump took the reader to stays lit up (ms). */
const HIGHLIGHT_MS = 2000;

/** The messages of one day (newest first, as the list is), under that day's label. */
type Day = { key: string; sentAt: string; indexes: number[] };

/** The loaded messages (newest first) cut into days, each a run of consecutive messages sent on the same day. */
function daysOf(messages: ChatMessageDto[]): Day[] {
  const days: Day[] = [];
  const keys = new Set<string>();
  messages.forEach((message, index) => {
    const day = dayKey(message.sentAt);
    const last = days.at(-1);
    if (last && last.key.split("#")[0] === day) {
      last.indexes.push(index);
      return;
    }
    // A day cannot come twice in order; should messages ever be out of order, the keys still differ.
    let key = day;
    for (let n = 2; keys.has(key); n++) key = `${day}#${n}`;
    keys.add(key);
    days.push({ key, sentAt: message.sentAt, indexes: [index] });
  });
  return days;
}

/** The id of the newest message among rows in view (one the server has), or null when none is. */
function newestOf(rows: HTMLElement[]): number | null {
  const ids = rows.map((row) => Number(row.dataset.messageId)).filter((id) => Number.isFinite(id) && id > 0);
  return ids.length > 0 ? Math.max(...ids) : null;
}

type Paging = { hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown };

/**
 * Reads the next page when the element this returns a ref for comes within `margin` of the visible part of `root`:
 * before the reader reaches the end of what is loaded, so they seldom see it load.
 */
function useReadAhead(root: RefObject<HTMLElement | null>, paging: Paging, margin: string) {
  const [edge, setEdge] = useState<HTMLElement | null>(null);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = paging;
  useEffect(() => {
    if (!edge || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { root: root.current, rootMargin: margin },
    );
    observer.observe(edge);
    return () => observer.disconnect();
  }, [edge, root, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, margin]);
  return setEdge;
}

const SKELETON_WIDTHS = ["w-44", "w-64", "w-32", "w-56", "w-40", "w-72", "w-36", "w-52"];

/** Bubbles in the shape of a conversation, where messages are on their way. */
function MessageSkeletons({ count, label }: { count: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2 py-1">
      {Array.from({ length: count }, (_, i) => {
        const mine = i % 3 === 2;
        return (
          <div key={i} className={`flex items-end gap-2 ${mine ? "flex-row-reverse" : ""}`}>
            {!mine && <Skeleton className="size-8 shrink-0 rounded-full" />}
            <Skeleton className={`h-9 max-w-[70%] rounded-2xl ${SKELETON_WIDTHS[i % SKELETON_WIDTHS.length]}`} />
          </div>
        );
      })}
    </div>
  );
}

/** Whether the page is in front: a conversation is only marked read while someone can see it. */
function useDocumentVisible() {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/** Two messages close enough in time from the same person are drawn as one run (one avatar, one name). */
const sameRun = (earlier: ChatMessageDto, later: ChatMessageDto) =>
  earlier.kind === "Text" && later.kind === "Text" && earlier.senderId === later.senderId
  && dayKey(earlier.sentAt) === dayKey(later.sentAt)
  && new Date(later.sentAt).getTime() - new Date(earlier.sentAt).getTime() < GROUP_WINDOW_MS;

/** Three dots that bounce in an incoming bubble (with its tail), with who is typing beside them. */
function TypingBubble({ typers }: { typers: ConversationMemberDto[] }) {
  const { t } = useLocale();
  if (typers.length === 0) return null;
  const first = typers[0];
  return (
    <div className="mt-2 flex items-end gap-2" aria-live="polite">
      <UserAvatar fullName={first.fullName} avatarUrl={first.avatarUrl} size="sm" className="me-1.5 size-8" />
      <span
        data-bubble
        data-side="in"
        data-first
        data-last
        data-tail
        data-fill=""
        className="bubble relative flex items-center gap-1 px-3 py-2.5"
        aria-label={t("messages.typing").replace("{name}", typers.map((m) => givenName(m.fullName)).join(", "))}
      >
        {[0, 1, 2].map((dot) => (
          <span key={dot} className="size-1.5 animate-bounce rounded-full motion-reduce:animate-none bg-muted" style={{ animationDelay: `${dot * 150}ms` }} />
        ))}
        <span aria-hidden className="bubble-tail" />
      </span>
    </div>
  );
}

/** Those of `ids` (the oldest first) among the loaded messages: the ones to watch for being seen. */
function loadedAmong(ids: number[], messages: ChatMessageDto[]): number[] {
  if (ids.length === 0) return NOTHING_UNREAD;
  const loaded = new Set(messages.map((message) => message.id));
  return ids.filter((id) => loaded.has(id));
}

/**
 * The way to the next of `ids` (messages with something new to the reader: reactions to theirs, mentions of them; the
 * oldest first, as the server lists them). The ones it took them to that are not seen yet as far as the server knows
 * are remembered, so the next press goes on to the next one at once, as on Telegram (around again once all were). Not
 * a place to come back from: Telegram's @ and heart leave no way back either.
 */
function useNextUnseen(ids: number[], goTo: (messageId: number, remember: boolean) => void) {
  const pressed = useRef(new Set<number>());
  return useCallback(() => {
    if (ids.length === 0) return;
    const current = pressed.current;
    for (const id of current) if (!ids.includes(id)) current.delete(id);
    let next = ids.find((id) => !current.has(id));
    if (next === undefined) {
      current.clear();
      next = ids[0];
    }
    current.add(next);
    goTo(next, false);
  }, [ids, goTo]);
}

/**
 * A corner button to the next message with something new to the reader (Telegram's @ and heart): a 48px circle with
 * how many on it, in the page all along and faded in while there are any (a hidden one is inert: not focusable nor
 * read), `slot` slots above the bottom one (see .chat-corner). A right click or a long touch opens its menu, whose one
 * item marks them all seen.
 */
function UnseenCornerButton({ visible, slot, count, label, badgeLabel, markAllLabel, icon, testId, onPress, onMarkAll }: {
  visible: boolean;
  slot: number;
  count: number;
  /** What it does, for its tooltip and menu, and before the count for a screen reader. */
  label: string;
  /** What the count is of, read before it on the badge. */
  badgeLabel: string;
  markAllLabel: string;
  icon: ReactNode;
  testId: string;
  onPress: () => void;
  onMarkAll: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  const longPress = useLongPress(() => setMenuOpen(true));
  return (
    <>
      <div
        className="chat-corner absolute inset-0"
        data-visible={visible || undefined}
        inert={!visible}
        aria-hidden={!visible || undefined}
        style={{ "--corner-slot": slot } as CSSProperties}
      >
        <span
          ref={trigger}
          className="block rounded-full"
          onContextMenu={(event) => {
            event.preventDefault();
            if (!longPress.handled()) setMenuOpen(true);
          }}
          {...longPress.handlers}
        >
          <Tooltip delay={400}>
            <Button isIconOnly variant="secondary" aria-label={`${label}: ${count}`} onPress={onPress} className={CORNER_BUTTON} data-testid={testId}>
              {icon}
              <UnreadBadge size="lg" label={formatUnreadConversations(count) ?? ""} srLabel={badgeLabel} className="absolute -end-1 -top-1" />
            </Button>
            <Tooltip.Content>{label}</Tooltip.Content>
          </Tooltip>
        </span>
      </div>
      <Popover
        isOpen={menuOpen && visible}
        onOpenChange={setMenuOpen}
        triggerRef={trigger}
        placement="top end"
        offset={6}
        className="message-menu dropdown__popover outline-none"
      >
        <Dialog aria-label={label} className="outline-none">
          <Menu
            aria-label={label}
            autoFocus="first"
            className="p-1.5"
            onAction={() => {
              setMenuOpen(false);
              onMarkAll();
            }}
          >
            <Menu.Item id="seenAll" textValue={markAllLabel}>
              <CheckDouble className="size-4" />
              <Label className="whitespace-nowrap">{markAllLabel}</Label>
            </Menu.Item>
          </Menu>
        </Dialog>
      </Popover>
    </>
  );
}

/**
 * One conversation: its messages (newest at the bottom, older ones read ahead as the reader scrolls up), the latest
 * pinned one above them, the box to write in, and the panels for its details, pinned messages and search. The list
 * scrolls from the bottom (column-reverse), so it stays on the newest message as they come and older pages added at the
 * top do not move what is in view. A jump to a message that is not loaded (a search result, an old pin) shows the
 * messages around it instead, however far back, with a way back to the latest. The others' messages are marked read as
 * they are seen (useReadOnSight), while the page is in front. So are the others' reactions to the reader's messages
 * that are new to them (useSeenOnSight), as on Telegram: while there are any, a heart above the way down takes the
 * reader to the oldest such message, and its reactions grow once as they are seen. Messages that mention the reader (or
 * everyone, or answer one of theirs) stay new to them until seen the same way, whatever was read: an @ between the way
 * down and the heart takes them to the oldest such message. Messages can be selected to forward or delete several at
 * once, as on Telegram ("Select" in a message's menu): the box to write in gives way to the selection's bar meanwhile.
 */
export function ConversationThread({ conversationId, myId, onBack, onLeft }: {
  conversationId: number;
  myId: number | undefined;
  onBack: () => void;
  /** The current user left it or deleted it on their side: the page shows the list again. */
  onLeft: () => void;
}) {
  const { t, locale } = useLocale();
  const visible = useDocumentVisible();
  // Read again each minute too, for the others' "active now".
  const { currentData: conversation, isError: conversationFailed } = useGetConversationQuery({ id: conversationId }, { pollingInterval: 60_000 });
  const thread = useThreadMessages(conversationId, conversation?.lastMessage?.id);
  const { messages, around, atLatest, isLoading, isError, showAround, goToLatest, put: putMessage, remove: removeMessage, refreshMessage, refreshAfterChange } = thread;
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // A jump being animated: the reader's place is not held meanwhile, so the animation is not cut short.
  const jumping = useRef<AbortController | null>(null);
  const animating = useRef(false);
  // Declared before the effects that scroll, so its layout effect measures the list before they move it.
  const { capture: captureAnchor, visible: rowsInView } = useScrollAnchor(scroller, list, { stickToBottom: atLatest, paused: animating }, [messages]);
  // A screen and a half ahead going back, where there is the most to read; less towards the present.
  const olderEdge = useReadAhead(scroller, thread.older, "1200px 0px 0px 0px");
  const newerEdge = useReadAhead(scroller, thread.newer, "0px 0px 200px 0px");
  // Pins whose message's time has come (auto-delete) leave the bar at once.
  const pinned = useUnexpired(useGetPinnedChatMessagesQuery({ id: conversationId }).currentData);

  const [markRead] = useMarkConversationReadMutation();
  const [markReactionsSeen] = useMarkReactionsSeenMutation();
  const [markMentionsSeen] = useMarkMentionsSeenMutation();
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const [react] = useReactToChatMessageMutation();
  const [pin] = usePinChatMessageMutation();
  const [unpin] = useUnpinChatMessageMutation();
  const [recall, { isLoading: isRecalling }] = useRecallChatMessageMutation();
  const [hide] = useHideChatMessageMutation();
  const [vote] = useVoteChatPollMutation();
  const [addPollOption] = useAddChatPollOptionMutation();
  const [closePoll, { isLoading: isClosingPoll }] = useCloseChatPollMutation();
  const [deleteMessages] = useDeleteChatMessagesMutation();

  const [replyTo, setReplyTo] = useState<ChatMessageDto | null>(null);
  const [editing, setEditing] = useState<ChatMessageDto | null>(null);
  const [forwarding, setForwarding] = useState<ChatMessageDto | null>(null);
  // The selected messages forwarded together.
  const [forwardingMany, setForwardingMany] = useState<ChatMessageDto[] | null>(null);
  const [recalling, setRecalling] = useState<ChatMessageDto | null>(null);
  // An id, so the dialog follows the message as reactions come and go; and the tab it opens on.
  const [reactionsOf, setReactionsOf] = useState<{ id: number; tab: ReactionsTab } | null>(null);
  // A message's menu (a right click, a long touch), and a reaction chip's: one each for the whole thread.
  const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
  const [chipMenu, setChipMenu] = useState<ChipMenuTarget | null>(null);
  // Ids too, so the votes follow the poll as people vote.
  const [pollVotesOf, setPollVotesOf] = useState<number | null>(null);
  const [closingPoll, setClosingPoll] = useState<ChatMessageDto | null>(null);
  const [panel, setPanel] = useState<SidePanel | null>(null);
  const pendingJump = useRef<number | null>(null);
  // The messages the reader jumped from (a quoted reply, a pin, a search result), the latest last: the way back to the
  // latest messages takes them back to these first, skipping those they have scrolled past since.
  const [returns, setReturns] = useState<number[]>([]);
  // Far enough up for the way down to the latest message to be offered.
  const [away, setAway] = useState(false);
  // A smooth scroll under way that set off near the latest messages: the way down is not shown on its way, so it does
  // not blink (it is decided where the scroll ends).
  const holdingDown = useRef(false);
  const passedFrame = useRef(0);
  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const far = Math.abs(event.currentTarget.scrollTop) >= GO_DOWN_THRESHOLD;
    if (!(far && holdingDown.current)) setAway((current) => (current === far ? current : far));
    // Places to return to that are now in view, or above it, are passed (once a frame); not by a jump going by them.
    if (passedFrame.current || animating.current) return;
    passedFrame.current = requestAnimationFrame(() => {
      passedFrame.current = 0;
      const newest = newestOf(rowsInView());
      if (newest === null) return;
      setReturns((current) => (current.some((id) => id <= newest) ? current.filter((id) => id > newest) : current));
    });
  }, [rowsInView]);
  useEffect(() => () => cancelAnimationFrame(passedFrame.current), []);
  // The clock the "edit" action (15 minutes after sending) and the polls' countdowns go by, moved on twice a minute; a
  // vote that comes in just after a deadline is refused by the server anyway.
  const [now, setNow] = useState(() => Date.now());
  // The reader's own clock for "active now": renewed whenever a presence signal changes who is.
  const presenceNow = usePresenceClock();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const members = useMemo(() => conversation?.members ?? [], [conversation]);
  // What the reader's role and what the group lets its members do allow them here (everything until the conversation is
  // known: the server decides): one object while they stay the same, so the rows are not drawn again each time the
  // conversation is read.
  const myRole = conversation?.myRole ?? "Member";
  const isGroup = conversation?.isGroup ?? false;
  const dissolved = isDissolved(conversation);
  const canKey = JSON.stringify(groupPermissions(conversation ?? UNKNOWN_CONVERSATION));
  const can = useMemo(() => JSON.parse(canKey) as GroupPermissions, [canKey]);
  // As messageRules, kept from `can`.
  const rules = useMemo<MessageRules>(
    () => (isGroup ? { myRole, canSend: can.send, canPin: can.pin, canReact: can.react, readOnly: dissolved } : OPEN_RULES),
    [isGroup, myRole, can, dissolved],
  );
  // A dissolved group's box gives way to a notice; what members may not send there the box works out (see permissions).
  const composerClosed: ComposerClosed | null = isGroup && dissolved ? "dissolved" : null;
  // The reader, for their own face on the reactions they chose (the conversation lists only the others).
  const { user } = useCurrentUser();
  const { currentData: profile } = useGetMyProfileQuery(undefined, { skip: myId === undefined });
  const me = useMemo<ConversationMemberDto | undefined>(
    () =>
      myId === undefined
        ? undefined
        : {
            userId: myId,
            fullName: user?.fullName ?? t("messages.you"),
            avatarUrl: profile?.avatarUrl ?? null,
            isActive: true,
            lastReadMessageId: 0,
            role: myRole,
            lastActiveAt: null,
            onlineUntil: null,
            lastSeenApprox: null,
          },
    [myId, user?.fullName, profile?.avatarUrl, myRole, t],
  );
  const canWrite = members.some((member) => member.isActive);
  const unread = conversation?.unreadCount ?? 0;

  // "New messages" goes above the first message after the one read when the conversation is first seen, or when the
  // page comes back to the front, with something unread: taken before it is marked read, it stays until the reader
  // writes (as on Messenger), so marking it read does not take it away.
  const [newSince, setNewSince] = useState<number | null>(null);
  const [seenAs, setSeenAs] = useState({ loaded: false, visible });
  const loaded = conversation !== undefined;
  if (loaded !== seenAs.loaded || visible !== seenAs.visible) {
    setSeenAs({ loaded, visible });
    if (loaded && visible && unread > 0) setNewSince(conversation.lastReadMessageId);
  }
  // The divider is scrolled to once, when it first appears out of sight.
  const scrolledToNew = useRef(false);
  const newDivider = useCallback((node: HTMLDivElement | null) => {
    if (!node || scrolledToNew.current) return;
    scrolledToNew.current = true;
    node.scrollIntoView({ block: "nearest" });
    // Not undone by the list holding the reader's place.
    captureAnchor();
  }, [captureAnchor]);

  // The others' messages after the one read, as the server counts them (not lines about the group), watched until seen.
  const readUpTo = conversation?.lastReadMessageId ?? 0;
  const unreadIds = useMemo(
    () => (myId === undefined || !conversation
      ? NOTHING_UNREAD
      : messages.filter((m) => m.id > readUpTo && m.senderId !== myId && m.kind !== "System").map((m) => m.id)),
    [messages, readUpTo, myId, conversation],
  );
  /**
   * Changes the conversation where it is kept: its details and the list's pages that have it; and the menu's count of
   * conversations with unread messages, when the change leaves this one no longer counted there (see countsAsUnread).
   * Judged on what is kept at the time, so two changes made at once (a read and a mention seen) take it off once.
   */
  const patchConversation = useCallback(
    (apply: (target: ConversationDto) => void) => {
      const kept = () => portalApi.endpoints.getConversation.select({ id: conversationId })(store.getState() as never).data;
      const before = kept();
      dispatch(portalApi.util.updateQueryData("getConversation", { id: conversationId }, apply));
      for (const arg of messagesApi.util.selectCachedArgsForQuery(store.getState() as never, "getConversationPages")) {
        dispatch(messagesApi.util.updateQueryData("getConversationPages", arg, (data) => {
          for (const page of data.pages) page.items.filter((item) => item.id === conversationId).forEach(apply);
        }));
      }
      const after = kept();
      if (before && after && countsAsUnread(before) && !countsAsUnread(after)) {
        dispatch(portalApi.util.updateQueryData("getUnreadConversationCount", undefined, (count) => Math.max(0, count - 1)));
      }
    },
    [conversationId, dispatch, store],
  );
  const readSeen = useCallback(
    (upToMessageId: number) => {
      // The conversation's count (and the list's, and the menu's) goes down at once; the server's answer reads them again.
      const newlyRead = unreadIds.filter((id) => id <= upToMessageId).length;
      patchConversation((target) => {
        const read = withReadUpTo(target, upToMessageId, newlyRead);
        target.lastReadMessageId = read.lastReadMessageId;
        target.unreadCount = read.unreadCount;
      });
      return markRead({ id: conversationId, upToMessageId }).unwrap();
    },
    [unreadIds, conversationId, patchConversation, markRead],
  );
  useReadOnSight(scroller, visible ? unreadIds : NOTHING_UNREAD, readUpTo, readSeen);

  // The reader's messages with reactions new to them, and the messages that mention them not seen yet (the oldest first,
  // as the server lists them), watched while loaded.
  const unseenReactionIds = conversation?.unreadReactionMessageIds ?? NOTHING_UNREAD;
  const unseenReactionsLoaded = useMemo(() => loadedAmong(unseenReactionIds, messages), [unseenReactionIds, messages]);
  const unseenMentionIds = conversation?.unreadMentionMessageIds ?? NOTHING_UNREAD;
  const unseenMentionsLoaded = useMemo(() => loadedAmong(unseenMentionIds, messages), [unseenMentionIds, messages]);
  /**
   * Takes messages out of the conversation's unseen reactions or mentions at once, where it is kept (the thread's
   * buttons and the list's badges go down; and the menu's count, for a muted conversation no longer counted there),
   * then tells the server, whose answer reads them again.
   */
  const markSeen = useCallback(
    (kind: "reactions" | "mentions", messageIds: number[]) => {
      if (kind === "reactions") {
        patchConversation((target) => {
          const seen = withReactionsSeen(target, messageIds);
          target.unreadReactionMessageIds = seen.unreadReactionMessageIds;
          target.unreadReactionCount = seen.unreadReactionCount;
        });
        return markReactionsSeen({ id: conversationId, markReactionsSeenCommand: { messageIds } }).unwrap();
      }
      patchConversation((target) => {
        const seen = withMentionsSeen(target, messageIds);
        target.unreadMentionMessageIds = seen.unreadMentionMessageIds;
        target.unreadMentionCount = seen.unreadMentionCount;
      });
      return markMentionsSeen({ id: conversationId, markMentionsSeenCommand: { messageIds } }).unwrap();
    },
    [patchConversation, markReactionsSeen, markMentionsSeen, conversationId],
  );
  // The messages whose reactions grow, as they are just seen.
  const [popping, setPopping] = useState<ReadonlySet<number>>(NO_POPS);
  const popTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = popTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);
  const seeReactions = useCallback(
    (messageIds: number[]) => {
      setPopping((current) => new Set([...current, ...messageIds]));
      const timer = setTimeout(() => {
        popTimers.current.delete(timer);
        setPopping((current) => {
          const next = new Set(current);
          for (const id of messageIds) next.delete(id);
          return next.size === 0 ? NO_POPS : next;
        });
      }, REACTION_POP_MS);
      popTimers.current.add(timer);
      return markSeen("reactions", messageIds);
    },
    [markSeen],
  );
  const seeMentions = useCallback((messageIds: number[]) => markSeen("mentions", messageIds), [markSeen]);
  const seeReactionsAgain = useSeenOnSight(scroller, visible ? unseenReactionsLoaded : NOTHING_UNREAD, seeReactions);
  const seeMentionsAgain = useSeenOnSight(scroller, visible ? unseenMentionsLoaded : NOTHING_UNREAD, seeMentions);
  /** What is in view now counts as seen: after a jump to a message in view already, the watchers report nothing new. */
  const seeAgain = useCallback(() => {
    seeReactionsAgain();
    seeMentionsAgain();
  }, [seeReactionsAgain, seeMentionsAgain]);
  const unseenReactions = conversation?.unreadReactionCount ?? 0;
  const unseenMentions = conversation?.unreadMentionCount ?? 0;
  // Every one new to the reader seen at once (a corner button's menu), as the server will have it.
  const markAllSeen = useCallback(
    (kind: "reactions" | "mentions", messageIds: number[]) => {
      if (messageIds.length === 0) return;
      markSeen(kind, messageIds).catch((failure) => toast.danger(toApiProblem(failure).detail ?? t("common.genericError")));
    },
    [markSeen, t],
  );

  // The newest message the server has: one on its way is nobody's business but the writer's.
  const newest = messages.find((message) => !isUnconfirmed(message));
  const typingIds = useTypingUsers(conversationId, newest ? `${newest.id}:${newest.senderId}` : "");
  const typers = members.filter((member) => typingIds.includes(member.userId));

  // Each member's avatar goes under the latest message they have read.
  const seenBy = useMemo(() => {
    const map = new Map<number, ConversationMemberDto[]>();
    for (const member of members) {
      const last = messages.find((message) => !isUnconfirmed(message) && message.id <= member.lastReadMessageId && message.kind !== "System");
      if (!last || last.senderId === member.userId) continue;
      map.set(last.id, [...(map.get(last.id) ?? []), member]);
    }
    return map;
  }, [members, messages]);
  const days = useMemo(() => daysOf(messages), [messages]);

  /** Stops a jump on its way (another scroll takes over). */
  const stopJump = useCallback(() => {
    jumping.current?.abort();
    jumping.current = null;
    animating.current = false;
    holdingDown.current = false;
  }, []);

  /**
   * Scrolls the list by `scroll` (one of scrollJump's), stopping any scroll on its way: the reader's place is not held
   * meanwhile, so the animation is not cut short, and is taken where it ends, which also decides whether the way down
   * is offered. `after` runs then, told whether the scroll got there (not given up for another, or taken over).
   */
  const runScroll = useCallback(
    (smooth: boolean, scroll: (box: HTMLElement, signal: AbortSignal) => Promise<boolean>, after?: (settled: boolean) => void) => {
      const box = scroller.current;
      if (!box) return;
      stopJump();
      const control = new AbortController();
      jumping.current = control;
      animating.current = smooth;
      holdingDown.current = smooth && Math.abs(box.scrollTop) < GO_DOWN_THRESHOLD;
      void scroll(box, control.signal).then((settled) => {
        if (jumping.current !== control) return;
        jumping.current = null;
        animating.current = false;
        holdingDown.current = false;
        setAway(Math.abs(box.scrollTop) >= GO_DOWN_THRESHOLD);
        captureAnchor();
        after?.(settled);
      });
      // A jump at once is where the reader now is, before anything else measures the list.
      if (!smooth) captureAnchor();
    },
    [stopJump, captureAnchor],
  );

  /**
   * Brings a loaded message to the middle of the view (animated over the last stretch at most, see scrollIntoPlace)
   * and lights it up for a moment once the scrolling has settled, so the light is seen; false when it is not loaded.
   */
  const showMessage = useCallback((messageId: number, smooth: boolean) => {
    const element = document.getElementById(`message-${messageId}`);
    if (!scroller.current || !element) return false;
    runScroll(smooth, (box, signal) => scrollIntoPlace(box, element, { smooth, signal }), (settled) => {
      // A message that was in view already gives the watchers nothing new to report: its reactions still count as seen.
      seeAgain();
      if (!settled) return;
      element.classList.add("message-highlight");
      setTimeout(() => element.classList.remove("message-highlight"), HIGHLIGHT_MS);
    });
    return true;
  }, [runScroll, seeAgain]);

  /** Brings the first unread message to the top of the view, under the "New messages" line (Telegram's way down). */
  const showFirstUnread = useCallback((messageId: number, smooth: boolean) => {
    const element = document.getElementById(`message-${messageId}`);
    if (!scroller.current || !element) return false;
    runScroll(smooth, (box, signal) => scrollIntoPlace(box, element, { smooth, signal, align: "start", margin: UNREAD_TOP_MARGIN }));
    return true;
  }, [runScroll]);

  /** The message the reader is at: the one they acted in (a quote clicked), else the one in the middle of the view. */
  const placeOfReader = useCallback((): number | null => {
    const box = scroller.current;
    if (!box || (atLatest && Math.abs(box.scrollTop) < 2)) return null;
    const focused = document.activeElement instanceof HTMLElement && box.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>("[data-message-id]")
      : null;
    const rows = rowsInView();
    const row = focused ?? rows[Math.floor(rows.length / 2)];
    const id = row ? Number(row.dataset.messageId) : Number.NaN;
    // Not a message still on its way: there is no going back to one the server does not have.
    return Number.isFinite(id) && id > 0 ? id : null;
  }, [atLatest, rowsInView]);

  // A jump to a message: scrolled to when it is loaded; otherwise the messages around it are read, in one request
  // however far back it is, and it is shown once they are there. Unless it is a way back, where the reader was is kept
  // (at the latest messages there is nothing to keep: the way down to them is offered whenever they are left).
  const goTo = useCallback(
    (messageId: number, remember: boolean) => {
      // A panel over the conversation (not docked beside it, the room being short) gives way.
      const sidePanel = document.querySelector<HTMLElement>("[data-side-panel]");
      if (sidePanel && getComputedStyle(sidePanel).position !== "static") setPanel(null);
      const from = remember ? placeOfReader() : null;
      if (from !== null && from !== messageId) setReturns((current) => (current.at(-1) === from ? current : [...current, from]));
      if (showMessage(messageId, smoothUnlessReduced() === "smooth")) return;
      pendingJump.current = messageId;
      showAround(messageId);
    },
    [placeOfReader, showMessage, showAround],
  );
  const jumpTo = useCallback((messageId: number) => goTo(messageId, true), [goTo]);
  // The pinned bar's jumps leave no way back, as on Telegram (going round the pins would pile them up).
  const goToPinned = useCallback((messageId: number) => goTo(messageId, false), [goTo]);
  // Before the browser paints the window around it: the reader lands on the message, not at the window's end (which
  // would also read on towards the present at once).
  useLayoutEffect(() => {
    const target = pendingJump.current;
    if (target === null || around !== target || isLoading) return;
    pendingJump.current = null;
    if (!isError && !showMessage(target, false)) toast.warning(t("messages.messageGone"));
  }, [around, isLoading, isError, messages, showMessage, t]);

  // The way down to the first unread message when it is not loaded: the window around the last message read before it
  // (the "New messages" line) is read, and the first one after it is brought to the top of the view before it is painted.
  const pendingUnread = useRef<number | null>(null);
  useLayoutEffect(() => {
    const anchor = pendingUnread.current;
    if (anchor === null || around !== anchor || isLoading) return;
    pendingUnread.current = null;
    if (isError) return;
    const first = messages.findLast((message) => message.id > anchor && !isUnconfirmed(message));
    if (!(first && showFirstUnread(first.id, false)) && !showMessage(anchor, false)) toast.warning(t("messages.messageGone"));
  }, [around, isLoading, isError, messages, showFirstUnread, showMessage, t]);

  // Back at the latest messages, the view is at its bottom again.
  useLayoutEffect(() => {
    if (around === null) scroller.current?.scrollTo({ top: 0 });
  }, [around]);

  /** The latest messages, at the bottom of the view: read first when the window shown does not reach them. */
  const goToEnd = useCallback(() => {
    if (!atLatest) {
      stopJump();
      void goToLatest();
      scroller.current?.scrollTo({ top: 0 });
      return;
    }
    const smooth = smoothUnlessReduced() === "smooth";
    runScroll(smooth, (box, signal) => scrollToEnd(box, { smooth, signal }));
  }, [atLatest, goToLatest, runScroll, stopJump]);

  // The way down, as on Telegram. First back to where the reader jumped from, the nearest place below the view first,
  // skipping places passed (in view above its middle, or scrolled past when not drawn). Else, while there is more than
  // one unread message and the first of them (the "New messages" line) is below the view, to it, at the top of the
  // view; it stays the line, so the next press finds it in view and goes on to the end. Else to the latest messages.
  const toLatest = useCallback(() => {
    const box = scroller.current;
    if (!box) return;
    const view = box.getBoundingClientRect();
    const viewTop = view.top + box.clientTop;
    const middle = viewTop + box.clientHeight / 2;
    const viewBottom = viewTop + box.clientHeight;
    const newestInView = newestOf(rowsInView());
    const ahead = returns.filter((id) => {
      const element = document.getElementById(`message-${id}`);
      if (element) return element.getBoundingClientRect().top >= middle;
      return newestInView === null || id > newestInView;
    });
    if (ahead.length > 0) {
      const nearest = Math.min(...ahead);
      setReturns(ahead.filter((id) => id !== nearest));
      goTo(nearest, false);
      return;
    }
    setReturns([]);

    if (unread > 1) {
      // The last message read before the unread ones: the "New messages" line once there is one.
      const anchor = newSince ?? readUpTo;
      // The loaded messages reach back to it (or to the very first): the first after it is among them, if any is.
      const reachesBack = messages.some((message) => message.id > 0 && message.id <= anchor) || !thread.older.hasNextPage;
      const first = reachesBack ? messages.findLast((message) => message.id > anchor && !isUnconfirmed(message)) : undefined;
      const element = first ? document.getElementById(`message-${first.id}`) : null;
      // Below the view: drawn under its bottom, or not loaded because the window shown ends before it.
      const below = element ? element.getBoundingClientRect().top > viewBottom : reachesBack && !first && !atLatest && around !== anchor;
      if (below) {
        if (newSince === null) {
          // It stays the line from now on; not one to scroll to as it appears.
          scrolledToNew.current = true;
          setNewSince(anchor);
        }
        if (first) showFirstUnread(first.id, smoothUnlessReduced() === "smooth");
        else {
          stopJump();
          pendingUnread.current = anchor;
          showAround(anchor);
        }
        return;
      }
    }
    goToEnd();
  }, [returns, rowsInView, goTo, unread, newSince, readUpTo, messages, thread.older.hasNextPage, atLatest, around, showFirstUnread, stopJump, showAround, goToEnd]);

  // The heart and the @: on to the next at each press, without waiting for the last one to be seen.
  const toNextUnseenReaction = useNextUnseen(unseenReactionIds, goTo);
  const toNextUnseenMention = useNextUnseen(unseenMentionIds, goTo);


  // The messages selected, as on Telegram (see selection): selecting while there are any. Those gone from the list
  // (removed, recalled meanwhile, out of a window left) leave the selection; none left ends it.
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const liveSelection = useMemo(() => pruneSelection(selection, messages), [selection, messages]);
  if (liveSelection !== selection) setSelection(liveSelection);
  const selecting = liveSelection.size > 0;
  // Read by the rows' toggle without drawing every row again at each toggle.
  const selectionNow = useRef(selection);
  const messagesNow = useRef(messages);
  useLayoutEffect(() => {
    selectionNow.current = liveSelection;
    messagesNow.current = messages;
  }, [liveSelection, messages]);
  // The message toggled last: where a Shift+click's range starts.
  const selectAnchor = useRef<number | null>(null);
  // Changed when selecting ends, so the box to write in takes the focus back.
  const [composerFocus, setComposerFocus] = useState(0);
  // The message whose checkbox takes the focus once selecting starts from its menu.
  const [focusSelect, setFocusSelect] = useState<number | null>(null);
  const endSelection = useCallback(() => {
    setSelection(NO_SELECTION);
    selectAnchor.current = null;
    setComposerFocus((n) => n + 1);
  }, []);
  const startSelection = useCallback((message: ChatMessageDto) => {
    setMenuTarget(null);
    setChipMenu(null);
    setSelection(new Map([[message.id, message.isRecalled]]));
    selectAnchor.current = message.id;
    setFocusSelect(message.id);
  }, []);
  const toggleSelect = useCallback(
    (message: ChatMessageDto, range: boolean) => {
      const current = selectionNow.current;
      let next: Selection;
      let capped = false;
      if (range && selectAnchor.current !== null && selectAnchor.current !== message.id) {
        ({ next, capped } = addToSelection(current, rangeOf(messagesNow.current, selectAnchor.current, message.id)));
      } else if (current.has(message.id)) {
        const without = new Map(current);
        without.delete(message.id);
        next = without;
      } else {
        ({ next, capped } = addToSelection(current, [message]));
      }
      if (capped) toast.warning(t("messages.select.limit").replace("{max}", String(MAX_SELECTED)));
      selectAnchor.current = message.id;
      selectionNow.current = next;
      if (next.size === 0) endSelection();
      else setSelection(next);
    },
    [t, endSelection],
  );
  // Dragging the mouse over messages selects them, as on Telegram (see useDragSelect); the cap is said once a drag.
  const dragCapped = useRef(false);
  const dragSelect = useCallback(
    (from: number, to: number, select: boolean, first: boolean) => {
      if (first) {
        dragCapped.current = false;
        setMenuTarget(null);
        setChipMenu(null);
      }
      const current = selectionNow.current;
      const { next, capped } = dragSelection(current, messagesNow.current, from, to, select);
      if (capped && !dragCapped.current) {
        dragCapped.current = true;
        toast.warning(t("messages.select.limit").replace("{max}", String(MAX_SELECTED)));
      }
      selectAnchor.current = to;
      if (next === current) return;
      selectionNow.current = next;
      if (next.size === 0) endSelection();
      else setSelection(next);
    },
    [t, endSelection],
  );
  useDragSelect(scroller, {
    stateOf: (id) => {
      const message = messagesNow.current.find((one) => one.id === id);
      return message && isSelectable(message) ? selectionNow.current.has(id) : undefined;
    },
    selecting: () => selectionNow.current.size > 0,
    onDrag: dragSelect,
  });
  // Once the menu it was started from has closed (and given the focus back), the message's checkbox takes it.
  useEffect(() => {
    if (focusSelect === null) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        document.getElementById(`message-${focusSelect}`)?.querySelector<HTMLElement>("[data-select-box] input")?.focus({ preventScroll: true });
        setFocusSelect(null);
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [focusSelect]);
  // Esc ends selecting, unless something over the thread (a dialog: React Aria's overlays stop the Esc they take) did.
  useEffect(() => {
    if (!selecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      endSelection();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selecting, endSelection]);

  // The box to write in, measured: the corner buttons stand just above it, and follow it as it grows or a reply bar
  // opens (their slide animates it).
  const composerBox = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = composerBox.current;
    if (!box) return;
    const measure = () => corner.current?.style.setProperty("--composer-height", `${box.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [conversationFailed]);

  // Files dropped anywhere on the thread go to the box, as if picked there; not while a message is edited (only its
  // text can change), when nobody can be written to, or when the reader may send no files here (a file of a kind they
  // may not send is refused by the box).
  const composer = useRef<MessageComposerHandle>(null);
  const drop = useFileDrop(
    canWrite && conversation !== undefined && editing === null && composerClosed === null && !selecting
      && (can.sendPhotos || can.sendVideos || can.sendFiles),
    (files) => composer.current?.addFiles(files),
  );

  const fail = useCallback((failure: unknown) => toast.danger(toApiProblem(failure).detail ?? t("common.genericError")), [t]);

  // Pins taken off from the bar or the panel: their loaded messages lose the pin mark at once (no line is added).
  const unpinnedHere = useCallback(
    (...messageIds: number[]) => {
      for (const message of messages) {
        if (message.pinnedAt !== null && messageIds.includes(message.id)) putMessage({ ...message, pinnedAt: null, pinnedById: null });
      }
    },
    [messages, putMessage],
  );

  const onAction = useCallback(
    (action: MessageAction, message: ChatMessageDto) => {
      switch (action) {
        case "reply":
          setEditing(null);
          setReplyTo(message);
          break;
        case "edit":
          setReplyTo(null);
          setEditing(message);
          break;
        case "forward":
          setForwarding(message);
          break;
        case "copy":
          void navigator.clipboard.writeText(message.content).then(() => toast.success(t("messages.copied")));
          break;
        case "pin":
          // The message is marked pinned and a line saying so is added: both are read.
          pin({ messageId: message.id }).unwrap()
            .then(() => {
              toast.success(t("messages.pinnedDone"));
              void refreshAfterChange(message.id);
            })
            .catch(fail);
          break;
        case "unpin":
          unpin({ messageId: message.id }).unwrap().then(() => refreshAfterChange(message.id)).catch(fail);
          break;
        case "recall":
          setRecalling(message);
          break;
        case "hide":
          hide({ messageId: message.id }).unwrap().then(() => removeMessage(message.id)).catch(fail);
          break;
        case "closePoll":
          setClosingPoll(message);
          break;
        case "retrySend": {
          // Not what the group no longer lets the reader send (the server would refuse it again): why is said instead.
          const restriction = restrictionOf(can, message.content, message.attachments.map((a) => a.kind));
          if (restriction) toast.danger(t(restriction));
          else if (message.clientMessageId) retryMessage(dispatch, message.clientMessageId);
          break;
        }
        case "discardSend":
          if (message.clientMessageId) discardMessage(dispatch, message.clientMessageId);
          break;
        case "select":
          startSelection(message);
          break;
      }
    },
    [pin, unpin, hide, fail, t, refreshAfterChange, removeMessage, dispatch, can, startSelection],
  );

  // The latest change asked for on each message (a reaction, a vote), numbered: only its answer is put, so a slow answer
  // to an earlier click cannot undo a newer one.
  const latestChange = useRef(new Map<number, number>());
  /**
   * Shows `local` (the message as the change will leave it) at once, then asks the server: its answer replaces it while
   * this is still the latest change to the message; on a refusal the message is read again and the reason shown.
   */
  const changeAtOnce = useCallback(
    (message: ChatMessageDto, local: ChatMessageDto | null, request: () => Promise<ChatMessageDto>) => {
      const change = (latestChange.current.get(message.id) ?? 0) + 1;
      latestChange.current.set(message.id, change);
      if (local) putMessage(local);
      const latest = () => latestChange.current.get(message.id) === change;
      return request()
        .then((answer) => {
          if (latest()) putMessage(answer);
        })
        .catch((failure) => {
          // A newer change still on its way puts what the server has when it is answered.
          if (latest()) void refreshMessage(message.id);
          fail(failure);
        });
    },
    [putMessage, refreshMessage, fail],
  );

  const onReact = useCallback(
    (message: ChatMessageDto, emoji: string | null, source?: Element | null) => {
      if (emoji !== null) {
        countReactionUse(emoji);
        // A reaction newly chosen flies to its chip from where it was picked.
        if (emoji !== myReactionOf(message, myId)) holdReactionFlight(message.id, emoji, source);
      }
      return changeAtOnce(
        message,
        myId === undefined ? null : { ...message, reactions: withMyReaction(message.reactions, myId, emoji) },
        () => react({ messageId: message.id, reactToChatMessageCommand: { emoji } }).unwrap(),
      );
    },
    [changeAtOnce, react, myId],
  );
  const onShowReactions = useCallback(
    (message: ChatMessageDto, tab: ReactionsTab = "all") => setReactionsOf({ id: message.id, tab }),
    [],
  );
  const onOpenMenu = useCallback((message: ChatMessageDto, at: { x: number; y: number } & MenuExtras) => {
    setChipMenu(null);
    setMenuTarget({ messageId: message.id, ...at });
  }, []);
  const onReactionMenu = useCallback((message: ChatMessageDto, emoji: string, chip: HTMLElement) => {
    setMenuTarget(null);
    setChipMenu({ messageId: message.id, emoji, chip });
  }, []);
  const onVote = useCallback(
    (message: ChatMessageDto, optionIds: number[]) =>
      changeAtOnce(
        message,
        myId === undefined || !message.poll ? null : { ...message, poll: withMyVotes(message.poll, myId, optionIds, Date.now()) },
        () => vote({ messageId: message.id, voteChatPollCommand: { optionIds } }).unwrap(),
      ),
    [changeAtOnce, vote, myId],
  );
  // A refusal is left to the poll, which keeps what was being written.
  const onAddPollOption = useCallback(
    (message: ChatMessageDto, text: string) =>
      addPollOption({ messageId: message.id, addChatPollOptionCommand: { text } }).unwrap().then(putMessage),
    [addPollOption, putMessage],
  );
  const onShowPollVotes = useCallback((message: ChatMessageDto) => setPollVotesOf(message.id), []);
  // Up arrow in an empty box: the newest loaded message the menu would offer to edit (the current user's own, not a
  // poll, not recalled, within the edit window) is opened for editing, as "edit" does.
  const onEditLast = useCallback(() => {
    // The current time, not the thread's coarser clock: never a message the server would no longer let be edited.
    const last = messages.find((message) => canEditMessage(message, myId, Date.now()));
    if (!last) return false;
    setReplyTo(null);
    setEditing(last);
    return true;
  }, [messages, myId]);
  const reactionsMessage = reactionsOf === null ? null : messages.find((message) => message.id === reactionsOf.id) ?? null;
  // Once there is nothing left to list (the last reaction removed with nobody's reading shown, the message recalled) the
  // list is closed for good, so a new reaction later does not open it again.
  if (
    reactionsOf !== null
    && (!reactionsMessage || reactionsMessage.isRecalled
      || (reactionTotal(reactionsMessage.reactions) === 0 && !(conversation?.isGroup && readersOf(reactionsMessage, members).length > 0)))
  ) {
    setReactionsOf(null);
  }
  const menuMessage = menuTarget === null ? null : messages.find((message) => message.id === menuTarget.messageId && !isUnconfirmed(message)) ?? null;
  const chipMessage = chipMenu === null ? null : messages.find((message) => message.id === chipMenu.messageId) ?? null;
  const menuContext = { ...rules, members, me, myId, isGroup, now };
  const selected = selecting ? messages.filter((message) => liveSelection.has(message.id)) : [];
  const recallable = selected.filter((message) => canRecallMessage(message, menuContext)).length;
  /**
   * Deletes the selected messages in one request (see deleteChatMessages): those recalled show as recalled, those
   * removed on the reader's side leave the list; selecting ends, and what was done is said.
   */
  const deleteSelected = async (forEveryone: boolean) => {
    const messageIds = selected.map((message) => message.id).sort((a, b) => a - b);
    try {
      const result = await deleteMessages({ id: conversationId, deleteChatMessagesCommand: { messageIds, forEveryone } }).unwrap();
      for (const id of result.recalled) {
        const message = messages.find((one) => one.id === id);
        if (message) putMessage(asRecalled(message, myId));
      }
      for (const id of result.hidden) removeMessage(id);
      const said = (key: string, count: number) => t(pluralKey(key, count)).replace("{count}", String(count));
      const summary = [
        result.recalled.length > 0 && said("messages.select.recalled", result.recalled.length),
        result.hidden.length > 0 && said("messages.select.hidden", result.hidden.length),
        result.refused.length > 0 && said("messages.select.refused", result.refused.length),
      ].filter(Boolean).join(" ");
      if (result.refused.length > 0) toast.warning(summary);
      else if (summary) toast.success(summary);
      endSelection();
    } catch (failure) {
      fail(failure);
    }
  };

  if (conversationFailed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted">
        {t("messages.notFound")}
        <Button size="sm" variant="secondary" onPress={onBack}>{t("messages.back")}</Button>
      </div>
    );
  }

  const partner = conversation && !conversation.isGroup ? conversation.members[0] : undefined;
  const activeOthers = members.filter((m) => m.isActive && isActiveNow(m.onlineUntil, presenceNow)).length;
  const subtitle = !conversation
    ? ""
    : typers.length > 0
      ? t("messages.typing").replace("{name}", typers.map((m) => givenName(m.fullName)).join(", "))
      : conversation.isGroup
        ? activeOthers > 0
          // "5 members · 3 active" as Telegram's header: the reader (here, so active) counts in it.
          ? `${t("messages.memberCount").replace("{count}", String(members.length + 1))} · ${t("messages.activeCount").replace("{count}", String(activeOthers + 1))}`
          : t("messages.memberCount").replace("{count}", String(members.length + 1))
        : partner && !partner.isActive
          ? t("messages.deactivated")
          : (lastActiveLabel(partner, t, presenceNow) ?? "");
  // The way down is offered away from the latest messages, and wherever the window shown does not reach them.
  const goDownVisible = away || (around !== null && !atLatest);
  const heartVisible = unseenReactions > 0 && unseenReactionIds.length > 0;
  const mentionVisible = unseenMentions > 0 && unseenMentionIds.length > 0;
  const unreadLabel = formatUnreadConversations(unread) ?? "";

  return (
    // A container: the side panel docks, floats over the conversation or covers it by the room the conversation has.
    <div className="@container/thread relative flex h-full min-h-0">
      <div className="relative flex min-w-0 flex-1 flex-col" {...drop.handlers}>
        <header className="flex items-center gap-2 border-b border-separator px-3 py-2">
          <span className="@min-[45rem]/messages:hidden">
            <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.back")} onPress={onBack}>
              <ArrowLeft className="size-4" />
            </Button>
          </span>
          {conversation ? (
            <button type="button" onClick={() => setPanel(panel === "info" ? null : "info")} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-focus">
              <ConversationAvatar conversation={conversation} size="sm" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold">{conversationName(conversation, t)}</span>
                {subtitle && <span className={`truncate text-xs ${typers.length > 0 ? "text-accent" : "text-muted"}`}>{subtitle}</span>}
              </span>
            </button>
          ) : (
            <Skeleton className="h-8 w-48 rounded-lg" />
          )}
          <span className="ms-auto flex items-center">
            <Tooltip delay={400}>
              <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.searchTitle")} onPress={() => setPanel(panel === "search" ? null : "search")}>
                <Magnifier className="size-4" />
              </Button>
              <Tooltip.Content>{t("messages.searchTitle")}</Tooltip.Content>
            </Tooltip>
            <Tooltip delay={400}>
              <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.info")} onPress={() => setPanel(panel === "info" ? null : "info")}>
                <CircleInfo className="size-4" />
              </Button>
              <Tooltip.Content>{t("messages.info")}</Tooltip.Content>
            </Tooltip>
          </span>
        </header>

        <PinnedBar
          key={conversationId}
          conversationId={conversationId}
          myId={myId}
          pinned={pinned}
          canPin={can.pin}
          scroller={scroller}
          rowsInView={rowsInView}
          busy={animating}
          version={messages}
          onJump={goToPinned}
          onOpenList={() => setPanel("pinned")}
          onUnpinned={unpinnedHere}
        />

        {/* The images of the loaded messages, one gallery: the viewer goes from one to the next, and back to the message. */}
        <ChatMediaGallery messages={messages} members={members} myId={myId} onGoToMessage={jumpTo}>
        <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scroller} onScroll={onScroll} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overflow-x-hidden scrollbar px-3 pt-10 pb-3">
          {/* Everything that is the list (what loads, grows and shrinks in it), in one box whose size the reader's place
              is held against; the column-reverse scroller keeps it at the bottom. */}
          <div ref={list} className="flex shrink-0 flex-col-reverse">
          {/* In a window further back the list ends (at the bottom) in placeholders; coming near them reads on towards the present. */}
          {thread.newer.hasNextPage && !thread.newer.isFetchNextPageError && (
            <div ref={newerEdge}>
              <MessageSkeletons count={2} label={t("messages.loadingMessages")} />
            </div>
          )}
          {thread.newer.isFetchNextPageError && !thread.newer.isFetchingNextPage && (
            <div className="flex items-center justify-center gap-3 py-2 text-sm text-muted">
              {t("messages.loadError")}
              <Button size="sm" variant="secondary" onPress={() => void thread.newer.fetchNextPage()}>{t("common.retry")}</Button>
            </div>
          )}
          {atLatest && <TypingBubble typers={typers} />}
          {days.map((day) => (
            // A day is its own box, its label last (so on top, in this bottom-up list) and sticky: while any of the
            // day is in view, its label stays at the top of the view, over the messages; the next day's pushes it away.
            <div key={day.key} data-day={day.key} className="flex shrink-0 flex-col-reverse">
              {day.indexes.map((index) => {
                const message = messages[index];
                const older: ChatMessageDto | undefined = messages[index + 1];
                const newer: ChatMessageDto | undefined = messages[index - 1];
                const firstNew = newSince !== null && message.id > newSince && (!older || older.id <= newSince);
                return (
                  // By the id the writer gave it, when it has one: the row stays as the server's copy replaces it.
                  <Fragment key={message.clientMessageId ?? message.id}>
                    <MessageItem
                      message={message}
                      members={members}
                      isGroup={isGroup}
                      rules={rules}
                      myId={myId}
                      me={me}
                      popReactions={popping.has(message.id)}
                      startsGroup={!older || !sameRun(older, message)}
                      endsGroup={!newer || !sameRun(message, newer)}
                      seenBy={seenBy.get(message.id) ?? SEEN_BY_NOBODY}
                      now={rowClock(message, now)}
                      onAction={onAction}
                      onReact={onReact}
                      onShowReactions={onShowReactions}
                      onOpenMenu={onOpenMenu}
                      onReactionMenu={onReactionMenu}
                      onJumpTo={jumpTo}
                      onVote={onVote}
                      onAddPollOption={onAddPollOption}
                      onShowPollVotes={onShowPollVotes}
                      selecting={selecting}
                      selected={selecting && liveSelection.has(message.id)}
                      onToggleSelect={toggleSelect}
                    />
                    {/* Drawn after the message, so above it in this bottom-up list; under the day's label. */}
                    {firstNew && (
                      <div ref={newDivider} className="my-3 flex items-center gap-3 px-1" data-testid="new-messages">
                        <Separator className="flex-1 bg-danger/40" />
                        <span className="shrink-0 text-xs font-medium text-danger">{t("messages.newMessages")}</span>
                        <Separator className="flex-1 bg-danger/40" />
                      </div>
                    )}
                  </Fragment>
                );
              })}
              {/* Clicks go through to the messages under it. Sticky offsets count from inside the scroller's top padding
                  (pt-10, 2.5rem): -2rem holds it 0.5rem under the edge of the view. */}
              <div className="pointer-events-none sticky -top-8 z-10 my-3 flex justify-center">
                <p data-testid="day-label" className="rounded-full bg-default px-2.5 py-0.5 text-[0.6875rem] text-muted shadow-sm">
                  {dayLabel(day.sentAt, locale, { today: t("messages.today"), yesterday: t("messages.yesterday") })}
                </p>
              </div>
            </div>
          ))}
          {/* While older messages remain the list ends (at the top) in placeholders; they are read well before the reader gets there. */}
          {thread.older.hasNextPage && !thread.older.isFetchNextPageError && (
            <div ref={olderEdge}>
              <MessageSkeletons count={3} label={t("messages.loadingMessages")} />
            </div>
          )}
          {thread.older.isFetchNextPageError && !thread.older.isFetchingNextPage && (
            <div className="flex items-center justify-center gap-3 py-2 text-sm text-muted">
              {t("messages.loadError")}
              <Button size="sm" variant="secondary" onPress={() => void thread.older.fetchNextPage()}>{t("common.retry")}</Button>
            </div>
          )}
          </div>
          {isLoading && <MessageSkeletons count={8} label={t("messages.loadingMessages")} />}
          {isError && (
            <div className="flex flex-col items-center gap-2 p-6 text-center text-sm text-muted">
              {t("messages.loadError")}
              <Button size="sm" variant="secondary" onPress={() => void thread.retry()}>{t("common.retry")}</Button>
            </div>
          )}
          {!isLoading && !isError && messages.length === 0 && conversation && (
            <div className="m-auto flex flex-col items-center gap-2 text-center text-sm text-muted">
              <ConversationAvatar conversation={conversation} size="lg" />
              {t("messages.startHint").replace("{name}", conversationName(conversation, t))}
            </div>
          )}
        </div>
        </div>
        </ChatMediaGallery>

        <div ref={composerBox}>
          {selecting && (
            <SelectionBar
              messages={selected}
              recallable={recallable}
              onClear={endSelection}
              onForward={() => setForwardingMany(selected)}
              onDelete={deleteSelected}
            />
          )}
          {/* Kept while messages are selected (what was being written, a reply, files on their way), only hidden. */}
          <div hidden={selecting}>
          <MessageComposer
            key={conversationId}
            conversationId={conversationId}
            members={members}
            myId={myId}
            isGroup={isGroup}
            canWrite={!conversation || canWrite}
            closed={composerClosed}
            permissions={can}
            replyTo={replyTo}
            editing={editing}
            onCancelReply={() => setReplyTo(null)}
            onCancelEdit={() => setEditing(null)}
            onEditLast={onEditLast}
            ref={composer}
            onSent={(message) => {
              // Written from a window further back: the view returns to the latest messages, where it now is. One just
              // written is there already (see outbox), a poll is put there.
              if (around !== null) void goToLatest();
              else if (!isUnconfirmed(message)) putMessage(message);
              // Writing answers what was new, and leaves the places jumped from behind.
              setNewSince(null);
              setReturns([]);
              stopJump();
              scroller.current?.scrollTo({ top: 0 });
            }}
            focusKey={`${replyTo?.id}:${editing?.id}:${composerFocus}`}
          />
          </div>
        </div>

        {/* The corner buttons, as on Telegram: from the bottom, the way down to the latest messages, the way to the oldest
            message mentioning the reader not seen yet (@), and the way to the oldest of the reader's messages with
            reactions new to them (the heart). All stay in the page and fade in and out (a hidden one is out of reach:
            inert, so not focusable nor read); each stands a slot higher for every one shown below it, just above the box
            to write in, at its end (see .chat-corner). */}
        <div ref={corner} className="pointer-events-none absolute bottom-0 end-2 z-20 size-12">
          <UnseenCornerButton
            visible={heartVisible}
            slot={(goDownVisible ? 1 : 0) + (mentionVisible ? 1 : 0)}
            count={unseenReactions}
            label={t("messages.unreadReactions")}
            badgeLabel={t("messages.unreadReactions")}
            markAllLabel={t("messages.markReactionsSeen")}
            icon={<HeartFill aria-hidden className="size-6" />}
            testId="unseen-reactions"
            onPress={toNextUnseenReaction}
            onMarkAll={() => markAllSeen("reactions", unseenReactionIds)}
          />
          <UnseenCornerButton
            visible={mentionVisible}
            slot={goDownVisible ? 1 : 0}
            count={unseenMentions}
            label={t("messages.goToMention")}
            badgeLabel={t("messages.mentions.unread")}
            markAllLabel={t("messages.mentions.markAllSeen")}
            icon={<At aria-hidden className="size-6" />}
            testId="unseen-mentions"
            onPress={toNextUnseenMention}
            onMarkAll={() => markAllSeen("mentions", unseenMentionIds)}
          />
          <div
            className="chat-corner absolute inset-0"
            data-visible={goDownVisible || undefined}
            inert={!goDownVisible}
            aria-hidden={!goDownVisible || undefined}
          >
            <Tooltip delay={400}>
              <Button
                isIconOnly
                variant="secondary"
                aria-label={unread > 0 ? `${t("messages.goToLatest")}. ${t("messages.unread")}: ${unreadLabel}` : t("messages.goToLatest")}
                onPress={toLatest}
                className={CORNER_BUTTON}
                data-testid="go-down"
              >
                <ArrowDown aria-hidden className="size-6" />
                {unread > 0 && (
                  <UnreadBadge
                    size="lg"
                    label={unreadLabel}
                    srLabel={t("messages.unread")}
                    muted={conversation?.isMuted}
                    className="absolute -end-1 -top-1"
                  />
                )}
              </Button>
              <Tooltip.Content>{t("messages.goToLatest")}</Tooltip.Content>
            </Tooltip>
          </div>
        </div>
        {/* Only a sign: dropping is another way to add files, the attach button stays the one for everyone. */}
        {drop.over && (
          <div aria-hidden className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-accent bg-background/85 text-accent backdrop-blur-sm" data-testid="drop-overlay">
            <FileArrowUp className="size-8" />
            <span className="text-sm font-medium">{t("messages.dropFiles")}</span>
          </div>
        )}
      </div>

      {conversation && panel === "info" && (
        <InfoPanel conversation={conversation} myId={myId} onOpenPanel={setPanel} onLeft={onLeft} onClose={() => setPanel(null)} />
      )}
      {conversation && panel === "pinned" && <PinnedPanel conversation={conversation} myId={myId} onJumpTo={jumpTo} onUnpinned={unpinnedHere} onClose={() => setPanel(null)} />}
      {conversation && panel === "search" && <SearchPanel conversation={conversation} myId={myId} onJumpTo={jumpTo} onClose={() => setPanel(null)} />}
      {conversation && (panel === "media" || panel === "files" || panel === "links") && (
        <SharedContentPanel
          conversation={conversation}
          myId={myId}
          tab={panel}
          onTab={setPanel}
          onJumpTo={jumpTo}
          onBack={() => setPanel("info")}
          onClose={() => setPanel(null)}
        />
      )}

      <ForwardDialog
        message={forwarding}
        messages={forwardingMany}
        myId={myId}
        onClose={() => {
          setForwarding(null);
          setForwardingMany(null);
        }}
        onForwarded={forwardingMany ? endSelection : undefined}
      />
      <ReactionsDialog
        message={reactionsMessage}
        members={members}
        isGroup={conversation?.isGroup ?? false}
        tab={reactionsOf?.tab ?? "all"}
        onClose={() => setReactionsOf(null)}
      />
      <MessageContextMenu
        target={menuTarget}
        message={menuMessage}
        context={menuContext}
        onReact={onReact}
        onAction={onAction}
        onShowReactions={onShowReactions}
        onClose={() => setMenuTarget(null)}
      />
      <ReactorsMenu target={chipMenu} message={chipMessage} onShowReactions={onShowReactions} onClose={() => setChipMenu(null)} />
      <PollVotesDialog
        message={pollVotesOf === null ? null : messages.find((message) => message.id === pollVotesOf) ?? null}
        members={members}
        myId={myId}
        onClose={() => setPollVotesOf(null)}
      />
      {closingPoll && (
        <ConfirmAction
          title={t("messages.poll.close")}
          message={t("messages.poll.closeConfirm")}
          confirmLabel={t("messages.poll.closeAction")}
          isPending={isClosingPoll}
          onConfirm={() =>
            closePoll({ messageId: closingPoll.id }).unwrap()
              .then(putMessage)
              .catch(fail)
              .finally(() => setClosingPoll(null))
          }
          onClose={() => setClosingPoll(null)}
        />
      )}
      {recalling && (
        <ConfirmAction
          title={t("messages.recallTitle")}
          // Someone else's (the group's leader or a deputy moderating): whose it is, named.
          message={
            recalling.senderId === myId
              ? t("messages.recallConfirm")
              : t("messages.recallOthersConfirm").replace("{name}", memberName(recalling.senderId, members, myId, t))
          }
          confirmLabel={t("messages.action.recall")}
          isPending={isRecalling}
          onConfirm={() =>
            recall({ messageId: recalling.id }).unwrap()
              .then(() => {
                setRecalling(null);
                void refreshMessage(recalling.id);
              })
              .catch((failure) => {
                fail(failure);
                setRecalling(null);
              })
          }
          onClose={() => setRecalling(null)}
        />
      )}
    </div>
  );
}
