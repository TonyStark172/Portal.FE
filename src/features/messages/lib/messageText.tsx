import type { ReactNode } from "react";
import type {
  ChatMentionDto,
  ChatMessageDto,
  ChatMessageSummaryDto,
  ChatSystemEvent,
  ConversationDto,
  ConversationMemberDto,
  LastSeenApprox,
  PostFileKind,
} from "@/shared/api/generated/portalApi";
import { autoDeleteLabel } from "./autoDelete";
import { ACTIVE_WINDOW_MS, isActiveNow } from "@/shared/realtime/presence";
import { validMentions } from "./mentions";
import { matchRanges } from "./searchText";

type Translate = (key: string) => string;

// "Active now" is decided with the page's presence (shared/realtime/presence): while the person's lease has not run out.
export { ACTIVE_WINDOW_MS, isActiveNow };

/** Telegram's approximate last seen, for someone whose last activity the reader may not see. */
const LAST_SEEN_APPROX: Record<NonNullable<LastSeenApprox>, string> = {
  Recently: "messages.lastSeen.recently",
  WithinWeek: "messages.lastSeen.withinWeek",
  WithinMonth: "messages.lastSeen.withinMonth",
  LongAgo: "messages.lastSeen.longAgo",
};

type Presence = Partial<Pick<ConversationMemberDto, "lastActiveAt" | "onlineUntil" | "lastSeenApprox">>;

/**
 * Someone's presence in words: "active now" while their lease runs, then "active just now", "active 5 minutes ago",
 * "… 2 hours ago", "… 3 days ago"; nothing beyond a month or when never seen. When privacy hides it (they hide theirs,
 * or the reader hides theirs) only the server's approximation is known, as Telegram's: "active recently", "within a
 * week", "within a month", "a long time ago".
 */
export function lastActiveLabel(person: Presence | null | undefined, t: Translate, now = Date.now()): string | null {
  if (!person) return null;
  if (person.lastSeenApprox) return t(LAST_SEEN_APPROX[person.lastSeenApprox]);
  if (isActiveNow(person.onlineUntil, now)) return t("messages.activeNow");
  if (!person.lastActiveAt) return null;
  const minutes = Math.max(0, Math.floor((now - new Date(person.lastActiveAt).getTime()) / 60_000));
  if (minutes < 1) return t("messages.lastSeen.justNow");
  if (minutes < 60) return t("messages.activeMinutesAgo").replace("{count}", String(minutes));
  if (minutes < 24 * 60) return t("messages.activeHoursAgo").replace("{count}", String(Math.floor(minutes / 60)));
  if (minutes < 30 * 24 * 60) return t("messages.activeDaysAgo").replace("{count}", String(Math.floor(minutes / (24 * 60))));
  return null;
}

/** A group's name, or the other person's in a direct conversation. */
export function conversationName(conversation: Pick<ConversationDto, "isGroup" | "name" | "members">, t: Translate): string {
  if (conversation.isGroup) return conversation.name ?? t("messages.group");
  return conversation.members[0]?.fullName ?? t("messages.deletedAccount");
}

/** The given name of a Vietnamese full name: its last word. */
export const givenName = (fullName: string) => fullName.trim().split(/\s+/).at(-1) ?? fullName;

/** Who someone in the conversation is, as a line about them says it: "you", their name, or "a deleted account". */
export function memberName(
  userId: number | null,
  members: ConversationMemberDto[],
  myId: number | undefined,
  t: Translate,
): string {
  if (userId !== null && userId === myId) return t("messages.you");
  return members.find((member) => member.userId === userId)?.fullName ?? t("messages.someone");
}

/** "[Image]", "[2 images]", "[Video]", "[File]"… for a message made of attachments only. */
export function attachmentsLabel(kinds: PostFileKind[], t: Translate): string {
  if (kinds.length === 0) return "";
  const first = kinds[0];
  const key = first === "Image" ? "messages.attachment.image" : first === "Video" ? "messages.attachment.video" : "messages.attachment.file";
  return kinds.length === 1 ? t(key) : t(`${key}Many`).replace("{count}", String(kinds.length));
}

type SystemLike = Pick<ChatMessageDto, "systemEvent" | "eventNames" | "senderId">;

const SYSTEM_TEMPLATES: Record<NonNullable<ChatSystemEvent>, string> = {
  GroupCreated: "messages.system.groupCreated",
  MembersAdded: "messages.system.membersAdded",
  MemberRemoved: "messages.system.memberRemoved",
  MemberLeft: "messages.system.memberLeft",
  GroupRenamed: "messages.system.groupRenamed",
  GroupPhotoChanged: "messages.system.groupPhotoChanged",
  GroupPhotoRemoved: "messages.system.groupPhotoRemoved",
  MessagePinned: "messages.system.messagePinned",
  DeputyAppointed: "messages.system.deputyAppointed",
  DeputyDismissed: "messages.system.deputyDismissed",
  LeadershipTransferred: "messages.system.leadershipTransferred",
  LeadershipTransferredAutomatically: "messages.system.leadershipTransferredAutomatically",
  GroupSettingsChanged: "messages.system.groupSettingsChanged",
  GroupDissolved: "messages.system.groupDissolved",
  HistoryVisibilityChanged: "messages.system.historyVisibilityChanged",
  // Turned off ("0"), it says so instead (see systemText).
  AutoDeleteChanged: "messages.system.autoDeleteSet",
};

/**
 * The events about the group's roles, rules and photo, whose names start with who did it ([actor, target]): the actor
 * is "you" when it is the reader, else their name as the server wrote it, which stays right after they leave the group
 * (with no name written, their name among the members).
 */
const ACTOR_NAMED: ReadonlySet<ChatSystemEvent> = new Set<ChatSystemEvent>([
  "DeputyAppointed",
  "DeputyDismissed",
  "LeadershipTransferred",
  "GroupSettingsChanged",
  "GroupPhotoChanged",
  "GroupPhotoRemoved",
  "GroupDissolved",
  "HistoryVisibilityChanged",
  "AutoDeleteChanged",
]);

/**
 * A line about the group, in the reader's language: "Lan added Hùng and Minh to the group", "An made Chi a deputy".
 * `{names}` is every name of the event; `{actor}` who did it; `{target}` whom it was done to (the second name). When
 * a group's leader is handed over automatically (their account was deactivated), the server does it: the names are the
 * old leader's and the new one's, and nobody is "you" (the old leader can no longer read it). A change of auto-delete
 * names who made it and the new time in seconds ("0": turned off): "Lan set messages to auto-delete after 1 week".
 */
export function systemText(message: SystemLike, members: ConversationMemberDto[], myId: number | undefined, t: Translate): string {
  const event = message.systemEvent ?? "GroupCreated";
  const [first = "", second = ""] = message.eventNames;
  let actor: string;
  if (event === "LeadershipTransferredAutomatically") actor = first;
  else if (ACTOR_NAMED.has(event) && message.senderId !== myId && first) actor = first;
  else actor = memberName(message.senderId, members, myId, t);
  if (event === "AutoDeleteChanged") {
    const seconds = Number(second);
    return seconds > 0
      ? t("messages.system.autoDeleteSet").replace("{actor}", actor).replace("{duration}", autoDeleteLabel(seconds, t))
      : t("messages.system.autoDeleteOff").replace("{actor}", actor);
  }
  return t(SYSTEM_TEMPLATES[event])
    .replace("{actor}", actor)
    .replace("{target}", second)
    .replace("{names}", message.eventNames.join(", "));
}

/**
 * The message a pin line takes the reader to: the one pinned, unless it is from before the reader joined a group that
 * hides its history from newcomers, or has been recalled, or deleted since (auto-deleted: the server sends the line
 * without it, `replyRemoved`); then there is nothing of it to show, and the line is plain text. A pin line never quotes what was pinned ("Lan pinned a message", Telegram's ActionPinnedNoText), so a hidden or
 * recalled one gives nothing away.
 */
export function pinJumpTarget(message: Pick<ChatMessageDto, "systemEvent" | "replyTo">): number | null {
  const pinned = message.replyTo;
  if (message.systemEvent !== "MessagePinned" || !pinned || pinned.isHidden || pinned.isRecalled) return null;
  return pinned.id;
}

/**
 * What a recalled message says in its place. Its writer recalling it is the usual "message unsent"; a leader or deputy
 * recalling someone else's (moderation) is named, as on Zalo: "you" when it was the reader, else their name, else
 * (they have left the group since) that a manager did it.
 */
export function recalledText(
  message: Pick<ChatMessageDto, "senderId" | "recalledById">,
  members: ConversationMemberDto[],
  myId: number | undefined,
  t: Translate,
): string {
  const by = message.recalledById;
  if (by === null || by === message.senderId) return t("messages.recalled");
  if (by === myId) return t("messages.recalledByMe");
  const name = members.find((member) => member.userId === by)?.fullName;
  return name ? t("messages.recalledBy").replace("{name}", name) : t("messages.recalledByManager");
}

/** What the list shows of the latest message: who said it (in a group, or when it is one's own) and what. */
export function previewText(
  message: ChatMessageSummaryDto,
  conversation: Pick<ConversationDto, "isGroup" | "members">,
  myId: number | undefined,
  t: Translate,
): string {
  if (message.kind === "System") return systemText(message, conversation.members, myId, t);
  const body = message.isRecalled
    ? t("messages.recalled")
    : message.kind === "Poll"
      ? `📊 ${message.content}`
      : message.content || attachmentsLabel(message.attachmentKinds, t);
  if (message.senderId === myId) return `${t("messages.you")}: ${body}`;
  if (!conversation.isGroup) return body;
  const sender = conversation.members.find((member) => member.userId === message.senderId);
  return sender ? `${givenName(sender.fullName)}: ${body}` : body;
}

const URL_PATTERN = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;

/** The text with its web addresses as links that open in a new tab; everything else stays plain text. */
export function linkify(text: string): ReactNode[] {
  return text.split(URL_PATTERN).map((part, index) =>
    index % 2 === 1 ? (
      <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 break-all">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

/** How a mention is drawn: its text bolder, in the bubble's accent (the reader's own blue bubble has a light one). */
export const MENTION_CLASS = "font-medium text-[var(--bubble-accent,var(--accent))]";
/** A mention of the reader (or of everyone) in someone else's message stands out a little more, as on Telegram. */
export const MENTION_OF_ME_CLASS = "rounded-[4px] bg-accent/15 px-0.5";

/** Whether a mention is of the reader: them by name, or "@all". */
export const mentionsReader = (mention: Pick<ChatMentionDto, "userId">, myId: number | undefined) =>
  mention.userId === null || (myId !== undefined && mention.userId === myId);

/** Draws a mention whose text (with any search marks in it) is `children`. */
export type MentionRenderer = (mention: ChatMentionDto, children: ReactNode, key: string) => ReactNode;

export type RichTextOptions = {
  /** Ranges of the text that mention someone (see mentions.ts); those that do not fit the text are left plain. */
  mentions?: readonly ChatMentionDto[] | null;
  /** Folded search words to mark, as highlightTerms. */
  terms?: readonly string[] | null;
  /** The reader, for mentions of them. */
  myId?: number;
  /** Mentions of the reader stand out (in a message someone else wrote). */
  highlightMine?: boolean;
  /** How a mention is drawn: a span by default. */
  renderMention?: MentionRenderer;
  /** Web addresses as links (true by default; not where the whole text is a button already). */
  links?: boolean;
};

/**
 * A message's text as drawn: its mentions styled (see MentionRenderer), its web addresses links, the words searched for
 * marked, wherever they fall (a mark can run across a mention or a link). Everything else stays plain text.
 */
export function richText(text: string, options: RichTextOptions = {}): ReactNode[] {
  const { myId, highlightMine = false, renderMention, links = true } = options;
  const marks = options.terms?.length ? matchRanges(text, [...options.terms]) : [];

  // [start, end) of the text, with the search marks that fall in it.
  const marked = (start: number, end: number): ReactNode[] => {
    const parts: ReactNode[] = [];
    let at = start;
    for (const [from, to] of marks) {
      if (to <= at || from >= end) continue;
      const markStart = Math.max(from, at);
      const markEnd = Math.min(to, end);
      if (markStart > at) parts.push(text.slice(at, markStart));
      parts.push(
        <mark key={`m${markStart}`} className="rounded-sm bg-warning/30 px-px text-inherit">
          {text.slice(markStart, markEnd)}
        </mark>,
      );
      at = markEnd;
    }
    if (at < end) parts.push(text.slice(at, end));
    return parts;
  };

  // [start, end) of the text, with its web addresses as links.
  const linked = (start: number, end: number): ReactNode[] => {
    if (!links) return marked(start, end);
    const parts: ReactNode[] = [];
    let at = start;
    for (const match of text.slice(start, end).matchAll(URL_PATTERN)) {
      const from = start + match.index;
      const to = from + match[0].length;
      if (from > at) parts.push(...marked(at, from));
      parts.push(
        <a key={`a${from}`} href={match[0]} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 break-all">
          {marked(from, to)}
        </a>,
      );
      at = to;
    }
    if (at < end) parts.push(...marked(at, end));
    return parts;
  };

  const parts: ReactNode[] = [];
  let at = 0;
  for (const mention of validMentions(text, options.mentions)) {
    const end = mention.offset + mention.length;
    if (mention.offset > at) parts.push(...linked(at, mention.offset));
    const key = `@${mention.offset}`;
    const children = marked(mention.offset, end);
    parts.push(
      renderMention ? (
        renderMention(mention, children, key)
      ) : (
        <span
          key={key}
          data-mention={mention.userId ?? "all"}
          className={`${MENTION_CLASS} ${highlightMine && mentionsReader(mention, myId) ? MENTION_OF_ME_CLASS : ""}`}
        >
          {children}
        </span>
      ),
    );
    at = end;
  }
  if (at < text.length) parts.push(...linked(at, text.length));
  return parts;
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic})*\s*){1,3}$/u;

/** A message of one to three emoji and nothing else, drawn large without a bubble as in Messenger. */
export const isEmojiOnly = (text: string) => text.length <= 32 && EMOJI_ONLY.test(text.trim());

/** The button that sends a thumbs-up when nothing is written. */
export const LIKE = "👍";
