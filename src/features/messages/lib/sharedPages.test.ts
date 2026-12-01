import { describe, expect, test } from "vitest";
import type { SharedChatItemDto, SharedChatItemPage } from "@/shared/api/generated/portalApi";
import { applyLatestSharedPage, filledSharedTabs, type SharedPages } from "./sharedPages";

const link = (messageId: number): SharedChatItemDto => ({ messageId, senderId: 2, sentAt: "2026-11-20T08:00:00Z", attachment: null, url: `https://example.com/${messageId}` });
const page = (ids: number[], nextBefore: number | null): SharedChatItemPage => ({ items: ids.map(link), nextBefore });
const ids = (data: SharedPages) => data.pages.map((p) => p.items.map((item) => item.messageId));

describe("the tabs with something shared", () => {
  test("are those counted above nothing, in order; unknown while the counts are not there", () => {
    expect(filledSharedTabs({ media: 0, files: 3, links: 5 })).toEqual(["files", "links"]);
    expect(filledSharedTabs({ media: 0, files: 0, links: 0 })).toEqual([]);
    expect(filledSharedTabs(undefined)).toBeNull();
  });
});

describe("bringing a shared list up to date with its first page", () => {
  test("puts what came on top, keeping the pages read further down", () => {
    const data: SharedPages = { pages: [page([30, 29, 28], 28), page([27, 26], null)], pageParams: [null, 28] };
    expect(applyLatestSharedPage(data, page([31, 30, 29], 29))).toBe(true);
    expect(ids(data)).toEqual([[31, 30, 29, 28], [27, 26]]);
    expect(data.pageParams).toEqual([null, 28]);
    expect(data.pages[0].nextBefore).toBe(28);
  });

  test("drops what is no longer there within the first page's reach", () => {
    const data: SharedPages = { pages: [page([30, 29, 28], 28), page([27, 26], null)], pageParams: [null, 28] };
    expect(applyLatestSharedPage(data, page([30, 28, 27], 27))).toBe(true);
    expect(ids(data)).toEqual([[30, 28, 27], [26]]);
  });

  test("changes nothing when nothing changed", () => {
    const data: SharedPages = { pages: [page([30, 29], 29), page([28], null)], pageParams: [null, 29] };
    expect(applyLatestSharedPage(data, page([30, 29], 29))).toBe(false);
    expect(ids(data)).toEqual([[30, 29], [28]]);
  });

  test("starts over from the first page when what came does not reach what was kept", () => {
    const data: SharedPages = { pages: [page([30, 29], 29), page([28], null)], pageParams: [null, 29] };
    expect(applyLatestSharedPage(data, page([50, 49], 49))).toBe(true);
    expect(ids(data)).toEqual([[50, 49]]);
    expect(data.pageParams).toEqual([null]);
  });

  test("takes the first page as the whole list when it is all there is", () => {
    const data: SharedPages = { pages: [page([30, 29], 29), page([28], null)], pageParams: [null, 29] };
    expect(applyLatestSharedPage(data, page([31, 30, 29, 28], null))).toBe(true);
    expect(ids(data)).toEqual([[31, 30, 29, 28]]);
    expect(data.pageParams).toEqual([null]);
  });
});
