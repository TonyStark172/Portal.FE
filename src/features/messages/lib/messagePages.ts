import type { ChatMessageDto, ChatMessagePage } from "@/shared/api/generated/portalApi";

/**
 * The pages of messages a thread has loaded, as its query keeps them: the newest page first, each newest message first.
 * These functions change them in place (inside the query cache's updater) as single messages come, change and go, so
 * that nothing loaded ever has to be read again as a whole.
 */
export type MessagePages = { pages: ChatMessagePage[]; pageParams: unknown[] };

/**
 * A message the current user sent that the server has not confirmed yet (on its way, or refused): it has a temporary,
 * negative id, which never goes to the server, each one written later lower.
 *
 * On its way, it is last, after everything that came in meanwhile (it is about to be the newest). Refused, as on
 * Telegram, it keeps the place it was written in: just after `afterId`, the newest message the server had then (null:
 * none), and after the ones written before it there. So it stays among those that came before it while the conversation
 * goes on; sent again, it is written anew (see outbox) and goes last.
 */
export type UnconfirmedMessage = ChatMessageDto & { afterId?: number | null; failed?: boolean };

export const isUnconfirmed = (message: Pick<ChatMessageDto, "id">): boolean => message.id < 0;

/** The id of the newest message the server has (not one still on its way), or null when none is loaded. */
export function newestLoadedId(data: MessagePages): number | null {
  let newest: number | null = null;
  for (const page of data.pages) {
    for (const item of page.items) if (!isUnconfirmed(item) && (newest === null || item.id > newest)) newest = item.id;
  }
  return newest;
}

/**
 * Where a message stands in the conversation, the newest the greatest: one the server has by its id; one on its way
 * after all of those; one refused just after its `afterId`. Among unconfirmed ones in the same place, the later written
 * the later.
 */
function rank(message: UnconfirmedMessage): [number, number] {
  if (!isUnconfirmed(message)) return [message.id, 0];
  return [message.failed ? (message.afterId ?? -Infinity) : Infinity, -message.id];
}
const isNewer = (a: UnconfirmedMessage, b: UnconfirmedMessage) => {
  const [a1, a2] = rank(a);
  const [b1, b2] = rank(b);
  return a1 > b1 || (a1 === b1 && a2 > b2);
};

/** Takes the unconfirmed messages out of the pages. */
function takeUnconfirmed(data: MessagePages): UnconfirmedMessage[] {
  const taken: UnconfirmedMessage[] = [];
  for (const page of data.pages) {
    if (!page.items.some(isUnconfirmed)) continue;
    taken.push(...page.items.filter(isUnconfirmed));
    page.items = page.items.filter((item) => !isUnconfirmed(item));
  }
  return taken;
}

/** Puts an unconfirmed message in its place among the loaded ones (last of all when every loaded one is newer). */
function place(data: MessagePages, message: UnconfirmedMessage): void {
  if (data.pages.length === 0) {
    data.pages = [{ items: [], nextBefore: null, nextAfter: null }];
    data.pageParams = [null];
  }
  for (const page of data.pages) {
    const index = page.items.findIndex((item) => isNewer(message, item));
    if (index >= 0) return void page.items.splice(index, 0, message);
  }
  data.pages[data.pages.length - 1].items.push(message);
}

/**
 * The server's copy of the message written as `local` has the id `id`: those written after it, still unconfirmed, go
 * after that copy, not before it (they were written after it, whatever came in meanwhile).
 */
function followConfirmed(unconfirmed: UnconfirmedMessage[], local: UnconfirmedMessage, id: number): void {
  for (const item of unconfirmed) if (item.id < local.id && (item.afterId ?? -Infinity) < id) item.afterId = id;
}

/** Puts unconfirmed messages back in their places, but none whose server copy is now loaded. */
function restoreUnconfirmed(data: MessagePages, unconfirmed: UnconfirmedMessage[]): void {
  if (unconfirmed.length === 0) return;
  const confirmed = new Map<string, number>();
  for (const page of data.pages) for (const item of page.items) if (item.clientMessageId && !isUnconfirmed(item)) confirmed.set(item.clientMessageId, item.id);
  const left = unconfirmed.filter((item) => !item.clientMessageId || !confirmed.has(item.clientMessageId));
  for (const item of unconfirmed) {
    const id = item.clientMessageId ? confirmed.get(item.clientMessageId) : undefined;
    if (id !== undefined) followConfirmed(left, item, id);
  }
  // The earliest written first, so that each later one finds those before it in place.
  for (const item of left.sort((a, b) => b.id - a.id)) place(data, item);
}

/** Whether the pages reach the latest message of the conversation (the newest page has nothing after it). */
export function reachesLatest(data: MessagePages): boolean {
  return data.pages.length > 0 && data.pages[0].nextAfter == null;
}

export function hasMessage(data: MessagePages, id: number): boolean {
  return data.pages.some((page) => page.items.some((item) => item.id === id));
}

/**
 * Puts a message the server returned in its place. One that is loaded is replaced; a new one goes first when the pages
 * reach the latest message (it is the latest now), and is left out of a window further back, which it does not belong to.
 */
export function putMessage(data: MessagePages, message: ChatMessageDto): void {
  // The server's copy of a message sent from here: it takes the place of the one shown while it was on its way.
  if (message.clientMessageId && !isUnconfirmed(message)) {
    const unconfirmed = takeUnconfirmed(data);
    const local = unconfirmed.find((item) => item.clientMessageId === message.clientMessageId);
    const left = unconfirmed.filter((item) => item !== local);
    if (local) followConfirmed(left, local, message.id);
    putConfirmed(data, message);
    restoreUnconfirmed(data, left);
    return;
  }
  putConfirmed(data, message);
}

function putConfirmed(data: MessagePages, message: ChatMessageDto): void {
  for (const page of data.pages) {
    const index = page.items.findIndex((item) => item.id === message.id);
    if (index >= 0) {
      page.items[index] = message;
      return;
    }
  }
  const newest = newestLoadedId(data);
  if (data.pages.length > 0 && reachesLatest(data) && (newest === null || message.id > newest)) {
    // The newest the server has: after those still on their way, before those refused.
    const items = data.pages[0].items;
    const index = items.findIndex((item) => isNewer(message, item));
    items.splice(index < 0 ? items.length : index, 0, message);
  }
}

/**
 * Shows a message the current user just sent, before the server has it, in its place (see UnconfirmedMessage). One with
 * no `afterId` yet was just written: it goes after the newest message loaded, which it is given as its `afterId`.
 * Nothing changes when it is there already.
 */
export function addUnconfirmed(data: MessagePages, message: UnconfirmedMessage): void {
  if (data.pages.some((page) => page.items.some((item) => item.id === message.id))) return;
  if (message.clientMessageId && data.pages.some((page) => page.items.some((item) => item.clientMessageId === message.clientMessageId))) return;
  const placed: UnconfirmedMessage = message.afterId === undefined ? { ...message, afterId: newestLoadedId(data) } : message;
  place(data, placed);
}

/** Marks an unconfirmed message as refused: it goes back to the place it was written in. */
export function markFailed(data: MessagePages, id: number): void {
  const taken = takeUnconfirmed(data);
  for (const item of taken) if (item.id === id) item.failed = true;
  restoreUnconfirmed(data, taken);
}

/** Takes a message out (removed on the reader's side). */
export function removeMessage(data: MessagePages, id: number): void {
  for (const page of data.pages) {
    const index = page.items.findIndex((item) => item.id === id);
    if (index >= 0) page.items.splice(index, 1);
  }
}

/** Replaces everything loaded by the latest page alone. */
export function resetToLatest(data: MessagePages, latest: ChatMessagePage): void {
  const unconfirmed = takeUnconfirmed(data);
  data.pages = [{ ...latest, items: [...latest.items] }];
  data.pageParams = [null];
  restoreUnconfirmed(data, unconfirmed);
}

/**
 * Brings pages that reach the latest message up to date with the latest page just read: its messages replace the loaded
 * ones or come in first when new, and loaded messages it should hold but does not (removed on the reader's side
 * elsewhere) go. Returns "gap" without changing anything when the latest page does not reach back to what is loaded:
 * more came in between than a page holds, and joining them would leave a hole. Messages still on their way stay first,
 * except those whose server copy the page brings (the hub can tell of it before the server answers the sender).
 */
export function mergeLatest(data: MessagePages, latest: ChatMessagePage): "merged" | "gap" {
  const newest = newestLoadedId(data);
  const oldestRead = latest.items.at(-1)?.id;
  // It reaches what is loaded when its oldest message is not newer than the newest loaded, or it is the whole conversation.
  if (newest !== null && oldestRead !== undefined && oldestRead > newest && latest.nextBefore != null) return "gap";
  const unconfirmed = takeUnconfirmed(data);
  mergeConfirmed(data, latest, newest);
  restoreUnconfirmed(data, unconfirmed);
  return "merged";
}

/** mergeLatest for the messages the server has, once it is known that the latest page joins them. */
function mergeConfirmed(data: MessagePages, latest: ChatMessagePage, newest: number | null): void {
  if (data.pages.length === 0 || newest === null) return resetToLatest(data, latest);
  if (latest.items.length === 0) {
    // Nothing is left to see.
    if (latest.nextBefore == null) resetToLatest(data, latest);
    return;
  }

  const oldestRead = latest.items[latest.items.length - 1].id;

  const read = new Map(latest.items.map((item) => [item.id, item]));
  for (const page of data.pages) {
    page.items = page.items.filter((item) => item.id < oldestRead || read.has(item.id)).map((item) => read.get(item.id) ?? item);
  }
  const added = latest.items.filter((item) => item.id > newest);
  data.pages[0].items.unshift(...added);
  data.pages[0].nextAfter = null;
}

/**
 * Brings what is loaded between `from` (inclusive; null: from the very first message) and `to` (exclusive; null: up to
 * the latest) up to date with `read`, the server's messages of that range as they are now (a page read with `before`
 * after a lost connection). Loaded ones it holds are replaced where they are, loaded ones it does not hold are gone (removed,
 * or cleared on the reader's side), and one it holds that was not loaded but lies among the loaded ones goes in its place.
 * Nothing outside the loaded messages is added: what is older than the last page, or newer than the first, stays for the
 * pages to read. Page boundaries stay as they are; when the range reaches the very first message, the last page is told
 * there is nothing older. Messages still on their way, or refused, keep their places.
 */
export function replaceRange(data: MessagePages, read: ChatMessageDto[], from: number | null, to: number | null): void {
  if (data.pages.length === 0) return;
  const inRange = (id: number) => (from === null || id >= from) && (to === null || id < to);
  const last = data.pages[data.pages.length - 1];
  // The loaded messages run from the last page's cursor (its oldest message when it was read) to the first page's.
  const floor = last.nextBefore ?? null;
  const ceiling = data.pages[0].nextAfter ?? null;
  const isLoadedRange = (id: number) => (floor === null || id >= floor) && (ceiling === null || id <= ceiling);

  const unconfirmed = takeUnconfirmed(data);
  const fresh = new Map(read.filter((item) => !isUnconfirmed(item) && inRange(item.id)).map((item) => [item.id, item]));
  const present = new Set<number>();
  for (const page of data.pages) {
    page.items = page.items.filter((item) => !inRange(item.id) || fresh.has(item.id)).map((item) => fresh.get(item.id) ?? item);
    for (const item of page.items) present.add(item.id);
  }
  for (const item of fresh.values()) if (!present.has(item.id) && isLoadedRange(item.id)) insertConfirmed(data, item);
  if (from === null && floor !== null && (to === null || to > floor)) last.nextBefore = null;
  restoreUnconfirmed(data, unconfirmed);
}

/**
 * Where to start reading the loaded messages again, a page at a time going back (the `before` of the first read), when
 * at most `pages` pages are read: from the newest loaded; in a window around a message with more pages loaded than that,
 * from where the pages around the one read first (the message jumped to) begin. Null when nothing is loaded.
 */
export function resyncStart(data: MessagePages, pages: number): number | null {
  const n = data.pages.length;
  // The page read first in a window around a message is the only one read without a cursor.
  const around = Math.max(0, data.pageParams.findIndex((param) => param == null));
  const first = Math.min(Math.max(0, around - Math.floor(pages / 2)), Math.max(0, n - pages));
  // Everything older than the oldest message of the pages before the first one read.
  for (let index = first - 1; index >= 0; index--) {
    const confirmed = data.pages[index].items.filter((item) => !isUnconfirmed(item));
    if (confirmed.length > 0) return confirmed[confirmed.length - 1].id;
  }
  const ceiling = data.pages[0]?.nextAfter;
  if (ceiling != null) return ceiling + 1;
  const newest = newestLoadedId(data);
  return newest === null ? null : newest + 1;
}

/** Puts a message the server has among the loaded ones by its id (none still on its way is there at the time). */
function insertConfirmed(data: MessagePages, message: ChatMessageDto): void {
  for (const page of data.pages) {
    const index = page.items.findIndex((item) => item.id < message.id);
    if (index >= 0) return void page.items.splice(index, 0, message);
  }
  data.pages[data.pages.length - 1].items.push(message);
}

/** The messages of all the pages, newest first, each once (pages read at different times may overlap). */
export function distinctMessages(pages: { items: ChatMessageDto[] }[] | undefined): ChatMessageDto[] {
  const seen = new Set<number>();
  const messages: ChatMessageDto[] = [];
  for (const message of (pages ?? []).flatMap((page) => page.items)) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    messages.push(message);
  }
  return messages;
}
