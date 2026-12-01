const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** The day of a message on the reader's clock, as a key ("2026-11-23") to tell when the day changes. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** "14:05". */
export function clockTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/** In the list: the time for today's last message, the date for an older one ("20/11", or "20/11/2025" last year). */
export function listTime(iso: string, locale: string, now = new Date()): string {
  const date = new Date(iso);
  if (sameDay(date, now)) return clockTime(iso, locale);
  const parts = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(date);
  if (date.getFullYear() !== now.getFullYear()) return parts.map((part) => part.value).join("");
  // Without the year, cut from the full date: asked for day and month alone, some locales change the separator
  // (Vietnamese gives "20-11" instead of "20/11").
  const year = parts.findIndex((part) => part.type === "year");
  const literal = parts[year - 1]?.type === "literal" ? year - 1 : year + 1;
  return parts.filter((_, index) => index !== year && index !== literal).map((part) => part.value).join("");
}

/** Between the messages of two days: "today", "yesterday", or the date with its weekday. */
export function dayLabel(iso: string, locale: string, labels: { today: string; yesterday: string }, now = new Date()): string {
  const date = new Date(iso);
  if (sameDay(date, now)) return labels.today;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return labels.yesterday;
  return new Intl.DateTimeFormat(locale, { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

/** Two messages close enough in time, from the same person, are drawn as one group (one avatar, tighter spacing). */
export const GROUP_WINDOW_MS = 5 * 60_000;

/** When a message was sent, in full: "20/11/2026, 14:05". */
export function dateTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/** How long ago, short and in the reader's language: "vừa xong", "5 phút trước", "hôm qua"…, then the date. */
export function relativeTime(iso: string, locale: string, labels: { justNow: string }, now = Date.now()): string {
  const elapsed = now - new Date(iso).getTime();
  const minute = 60_000;
  if (elapsed < minute) return labels.justNow;
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (elapsed < 60 * minute) return relative.format(-Math.floor(elapsed / minute), "minute");
  if (elapsed < 24 * 60 * minute) return relative.format(-Math.floor(elapsed / (60 * minute)), "hour");
  if (elapsed < 7 * 24 * 60 * minute) return relative.format(-Math.floor(elapsed / (24 * 60 * minute)), "day");
  return new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));
}

/** When something happened, for a list: "Hôm nay, 14:05", "Hôm qua, 09:12", or "20/11/2026, 14:05". */
export function whenLabel(iso: string, locale: string, labels: { today: string; yesterday: string }, now = new Date()): string {
  const date = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, now)) return `${labels.today}, ${clockTime(iso, locale)}`;
  if (sameDay(date, yesterday)) return `${labels.yesterday}, ${clockTime(iso, locale)}`;
  return dateTime(iso, locale);
}
