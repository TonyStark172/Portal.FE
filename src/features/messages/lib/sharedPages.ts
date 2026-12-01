import type { SharedChatContentCountsDto, SharedChatItemDto, SharedChatItemPage } from "@/shared/api/generated/portalApi";

/** The tabs of what was shared in a conversation, in the order they are shown. */
export type SharedTab = "media" | "files" | "links";
export const SHARED_TABS: readonly SharedTab[] = ["media", "files", "links"];

/** How many of a kind were shared, as the counts say (links: messages with a link, so roughly). */
export const sharedCount = (counts: SharedChatContentCountsDto, tab: SharedTab): number => counts[tab];

/**
 * The tabs with something in them, in order, as Telegram shows only those; null while the counts are not known (then
 * every tab is shown, as before there were counts). An empty array: nothing was shared at all.
 */
export function filledSharedTabs(counts: SharedChatContentCountsDto | null | undefined): SharedTab[] | null {
  return counts ? SHARED_TABS.filter((tab) => sharedCount(counts, tab) > 0) : null;
}

/** What an infinite query of shared content keeps: its pages, newest first, and what each was read from. */
export type SharedPages = { pages: SharedChatItemPage[]; pageParams: (number | null)[] };

const itemKey = (item: SharedChatItemDto) => `${item.messageId}:${item.attachment?.id ?? item.url}`;

/**
 * Brings the pages kept of a list of shared content up to date with its first page as it is now (`latest`), without
 * giving up the pages read further down, as Telegram puts what comes on top of the list it has. Changes `data` in place
 * (an Immer draft, from updateQueryData) and says whether anything changed.
 *
 * The first page reaches down to the message its `nextBefore` names (or to the start of the conversation when it is
 * null), and is what is there now in that range: what is kept from it is replaced (items of messages deleted or edited
 * since go), what is older is kept as it is. When nothing kept reaches into that range, what lies between may not have
 * been read, so the list starts over from the first page; so it does when the first page is all there is.
 */
export function applyLatestSharedPage(data: SharedPages, latest: SharedChatItemPage): boolean {
  const kept = data.pages.flatMap((page) => page.items);
  const newestKept = kept.reduce((newest, item) => Math.max(newest, item.messageId), -Infinity);
  const startOver = latest.nextBefore === null || kept.length === 0 || latest.nextBefore > newestKept;
  const floor = latest.nextBefore ?? -Infinity;
  const pages = startOver
    ? [latest]
    : data.pages.map((page, i) => {
        const older = page.items.filter((item) => item.messageId < floor);
        return { ...page, items: i === 0 ? [...latest.items, ...older] : older };
      });

  const before = data.pages.map((page) => `${page.items.map(itemKey).join()}|${page.nextBefore}`);
  const after = pages.map((page) => `${page.items.map(itemKey).join()}|${page.nextBefore}`);
  if (before.length === after.length && before.every((page, i) => page === after[i])) return false;

  data.pages = pages;
  if (startOver) data.pageParams = [null];
  return true;
}
