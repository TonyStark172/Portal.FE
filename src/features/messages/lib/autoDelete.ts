import type { ChatMessageDto, ConversationDto } from "@/shared/api/generated/portalApi";
import { pluralKey } from "@/shared/i18n";
import { groupPermissions } from "./groupRoles";

/**
 * Auto-deleting messages, as Telegram's: a conversation may have its new messages deleted for everyone some time after
 * they are sent (its `autoDeleteSeconds`, 0 for never). The server stamps each message with when it goes (`expiresAt`)
 * as it takes it, so a change only counts for the messages sent after it, and deletes them as their time comes; the
 * page hides them at that moment without waiting for it.
 */

type Translate = (key: string) => string;

const HOUR = 3600;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;
/** A month is 30 days, as the server's. */
export const MONTH = 30 * DAY;
export const YEAR = 365 * DAY;

/** The choices offered first: off, a day, a week, a month (Telegram's). */
export const AUTO_DELETE_PRESETS: readonly number[] = [0, DAY, WEEK, MONTH];

/** Every time the server takes ("Other…"): 1–6 days, 1–3 weeks, 1–6 months, a year. */
export const AUTO_DELETE_CHOICES: readonly number[] = [
  ...[1, 2, 3, 4, 5, 6].map((n) => n * DAY),
  ...[1, 2, 3].map((n) => n * WEEK),
  ...[1, 2, 3, 4, 5, 6].map((n) => n * MONTH),
  YEAR,
];

/** Whether the server takes this many seconds (0 turns it off). */
export const isAllowedAutoDelete = (seconds: number) => seconds === 0 || AUTO_DELETE_CHOICES.includes(seconds);

const counted = (key: string, count: number, t: Translate) => t(pluralKey(key, count)).replace("{count}", String(count));

/** A conversation's setting in words: "Tắt", "1 ngày", "2 tuần", "3 tháng", "1 năm". */
export function autoDeleteLabel(seconds: number, t: Translate): string {
  if (!(seconds > 0)) return t("messages.autoDelete.off");
  if (seconds % YEAR === 0) return counted("messages.autoDelete.years", seconds / YEAR, t);
  if (seconds % MONTH === 0) return counted("messages.autoDelete.months", seconds / MONTH, t);
  if (seconds % WEEK === 0) return counted("messages.autoDelete.weeks", seconds / WEEK, t);
  if (seconds % DAY === 0) return counted("messages.autoDelete.days", seconds / DAY, t);
  if (seconds >= HOUR) return counted("messages.autoDelete.hours", Math.floor(seconds / HOUR), t);
  return counted("messages.autoDelete.minutes", Math.max(1, Math.floor(seconds / 60)), t);
}

/** How long until a message goes, in its largest whole unit: "6 ngày", "23 giờ", "5 phút", "dưới 1 phút". */
export function remainingLabel(ms: number, t: Translate): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t("messages.autoDelete.lessThanMinute");
  if (minutes < 60) return counted("messages.autoDelete.minutes", minutes, t);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return counted("messages.autoDelete.hours", hours, t);
  return counted("messages.autoDelete.days", Math.floor(hours / 24), t);
}

/**
 * Whether the reader may change the setting: in a direct conversation either person; in a group whoever may change its
 * name and photo (the leader and deputies always, members when the leader lets them); never in a dissolved group. The
 * server decides; this only says what to offer.
 */
export const canChangeAutoDelete = (conversation: Pick<ConversationDto, "isGroup" | "myRole" | "memberPermissions" | "dissolvedAt">) =>
  !conversation.isGroup || groupPermissions(conversation).changeInfo;

type Expiring = Partial<Pick<ChatMessageDto, "expiresAt">>;

/** When a message goes (ms since the epoch), or null when it does not. */
export const expiryOf = (message: Expiring): number | null => (message.expiresAt ? new Date(message.expiresAt).getTime() : null);

/** Whether a message's time has come. */
export const isExpired = (message: Expiring, now: number) => {
  const at = expiryOf(message);
  return at !== null && at <= now;
};

/** The first time after `now` that one of the messages goes, or null when none will. */
export function nextExpiry(messages: readonly Expiring[], now: number): number | null {
  let next: number | null = null;
  for (const message of messages) {
    const at = expiryOf(message);
    if (at !== null && at > now && (next === null || at < next)) next = at;
  }
  return next;
}

/** The messages whose time has not come; the same array when none has gone. */
export function withoutExpired<T extends Expiring>(messages: T[], now: number): T[] {
  return messages.some((message) => isExpired(message, now)) ? messages.filter((message) => !isExpired(message, now)) : messages;
}
