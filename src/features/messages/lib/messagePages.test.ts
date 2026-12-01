import { describe, expect, test } from "vitest";
import type { ChatMessageDto, ChatMessagePage } from "@/shared/api/generated/portalApi";
import {
  addUnconfirmed,
  markFailed,
  distinctMessages,
  mergeLatest,
  newestLoadedId,
  putMessage,
  reachesLatest,
  removeMessage,
  replaceRange,
  resetToLatest,
  resyncStart,
  type MessagePages,
  type UnconfirmedMessage,
} from "./messagePages";

const message = (id: number, content = `m${id}`) => ({ id, content }) as ChatMessageDto;
const page = (ids: number[], nextBefore: number | null = null, nextAfter: number | null = null): ChatMessagePage => ({
  items: ids.map((id) => message(id)),
  nextBefore,
  nextAfter,
});
const loaded = (...pages: ChatMessagePage[]): MessagePages => ({ pages, pageParams: pages.map(() => null) });
const ids = (data: MessagePages) => distinctMessages(data.pages).map((m) => m.id);

describe("the latest page merged into what a thread has loaded", () => {
  test("adds the new messages in front and replaces the ones it already had", () => {
    const data = loaded(page([10, 9, 8], 8), page([7, 6, 5], 5));
    const latest = page([12, 11, 10], 10);
    latest.items[2] = message(10, "edited");

    expect(mergeLatest(data, latest)).toBe("merged");
    expect(ids(data)).toEqual([12, 11, 10, 9, 8, 7, 6, 5]);
    expect(data.pages[0].items[2].content).toBe("edited");
    // The older pages are as they were: nothing loaded is read again.
    expect(data.pages[1].items.map((m) => m.content)).toEqual(["m7", "m6", "m5"]);
  });

  test("reports a gap when more came in than a page holds, and changes nothing", () => {
    const data = loaded(page([10, 9, 8], 8));
    expect(mergeLatest(data, page([50, 49, 48], 48))).toBe("gap");
    expect(ids(data)).toEqual([10, 9, 8]);
  });

  test("joins when the latest page is the whole conversation, however few it shares with what is loaded", () => {
    const data = loaded(page([3, 2, 1]));
    expect(mergeLatest(data, page([6, 5, 4]))).toBe("merged");
    expect(ids(data)).toEqual([6, 5, 4, 3, 2, 1]);
  });

  test("drops a loaded message the latest page should hold but does not (removed on the reader's side elsewhere)", () => {
    const data = loaded(page([10, 9, 8, 7], 7));
    expect(mergeLatest(data, page([10, 8], 8))).toBe("merged");
    expect(ids(data)).toEqual([10, 8, 7]);
  });

  test("fills an empty thread", () => {
    const data = loaded(page([]));
    mergeLatest(data, page([2, 1]));
    expect(ids(data)).toEqual([2, 1]);
  });
});

describe("one message put in its place", () => {
  test("replaces the loaded one, wherever it is", () => {
    const data = loaded(page([10, 9], 9), page([8, 7]));
    putMessage(data, message(7, "changed"));
    expect(data.pages[1].items[1].content).toBe("changed");
  });

  test("goes first when it is new and the pages reach the latest message", () => {
    const data = loaded(page([10, 9]));
    putMessage(data, message(11));
    expect(ids(data)).toEqual([11, 10, 9]);
  });

  test("is left out of a window further back, which it is not part of", () => {
    const data = loaded(page([10, 9], 9, 10));
    expect(reachesLatest(data)).toBe(false);
    putMessage(data, message(99));
    expect(ids(data)).toEqual([10, 9]);
  });

  test("an older one that is not loaded is not added", () => {
    const data = loaded(page([10, 9], 9));
    putMessage(data, message(3));
    expect(ids(data)).toEqual([10, 9]);
  });
});

test("a message is taken out", () => {
  const data = loaded(page([10, 9, 8]));
  removeMessage(data, 9);
  expect(ids(data)).toEqual([10, 8]);
});

describe("messages sent from here that the server has not confirmed", () => {
  /** One on its way: a temporary (negative) id, and the id it is sent with. */
  const unconfirmed = (id: number, clientMessageId: string) => ({ id, content: `u${-id}`, clientMessageId }) as ChatMessageDto;
  /** The server's copy of one. */
  const confirmed = (id: number, clientMessageId: string) => ({ id, content: `m${id}`, clientMessageId }) as ChatMessageDto;

  test("go first, the newest first, and are not the newest the server has", () => {
    const data = loaded(page([10, 9]));
    addUnconfirmed(data, unconfirmed(-1, "a"));
    addUnconfirmed(data, unconfirmed(-2, "b"));
    expect(ids(data)).toEqual([-2, -1, 10, 9]);
    expect(newestLoadedId(data)).toBe(10);
    // Put back after the newer one: still in the order they were written.
    removeMessage(data, -1);
    addUnconfirmed(data, unconfirmed(-1, "a"));
    expect(ids(data)).toEqual([-2, -1, 10, 9]);
    // Once is enough.
    addUnconfirmed(data, unconfirmed(-1, "a"));
    expect(ids(data)).toEqual([-2, -1, 10, 9]);
  });

  test("are replaced by the server's copy, which goes after those still on their way", () => {
    const data = loaded(page([10, 9]));
    addUnconfirmed(data, unconfirmed(-1, "a"));
    addUnconfirmed(data, unconfirmed(-2, "b"));
    putMessage(data, confirmed(11, "a"));
    expect(ids(data)).toEqual([-2, 11, 10, 9]);
    putMessage(data, confirmed(12, "b"));
    expect(ids(data)).toEqual([12, 11, 10, 9]);
  });

  test("stay first when the latest page is merged, unless it brings their server copy (never shown twice)", () => {
    const data = loaded(page([10, 9]));
    addUnconfirmed(data, unconfirmed(-1, "a"));
    addUnconfirmed(data, unconfirmed(-2, "b"));
    // The hub told of "a" before the server answered its sender; someone else wrote meanwhile.
    const latest: ChatMessagePage = { items: [message(12), confirmed(11, "a"), message(10), message(9)], nextBefore: null, nextAfter: null };
    expect(mergeLatest(data, latest)).toBe("merged");
    expect(ids(data)).toEqual([-2, 12, 11, 10, 9]);
    // The answer comes after all: it is the one already there.
    putMessage(data, confirmed(11, "a"));
    expect(ids(data)).toEqual([-2, 12, 11, 10, 9]);
  });

  test("refused, go back to where they were written and stay there while others come in; sent again, go last", () => {
    const data = loaded(page([10, 9]));
    addUnconfirmed(data, unconfirmed(-1, "a"));
    addUnconfirmed(data, unconfirmed(-2, "b"));
    addUnconfirmed(data, unconfirmed(-3, "c"));
    // "a" went through; "b" was refused: it goes after "a", which was written before it.
    putMessage(data, confirmed(11, "a"));
    markFailed(data, -2);
    expect(ids(data)).toEqual([-3, -2, 11, 10, 9]);
    // Someone else writes, then "c" goes through: both after the refused one.
    putMessage(data, message(12));
    expect(ids(data)).toEqual([-3, 12, -2, 11, 10, 9]);
    putMessage(data, confirmed(13, "c"));
    expect(ids(data)).toEqual([13, 12, -2, 11, 10, 9]);
    // The latest page read again keeps it in its place.
    expect(mergeLatest(data, page([14, 13, 12, 11, 10, 9]))).toBe("merged");
    expect(ids(data)).toEqual([14, 13, 12, -2, 11, 10, 9]);
    // Sent again, it is written anew: last.
    removeMessage(data, -2);
    addUnconfirmed(data, unconfirmed(-4, "b"));
    expect(ids(data)).toEqual([-4, 14, 13, 12, 11, 10, 9]);
  });

  test("stay when the latest messages start over, or are the only ones", () => {
    const data = loaded(page([10, 9], 9));
    addUnconfirmed(data, unconfirmed(-1, "a"));
    expect(mergeLatest(data, page([50, 49], 49))).toBe("gap");
    expect(ids(data)).toEqual([-1, 10, 9]);
    resetToLatest(data, page([50, 49], 49));
    expect(ids(data)).toEqual([-1, 50, 49]);

    const fresh = loaded(page([]));
    addUnconfirmed(fresh, unconfirmed(-3, "c"));
    mergeLatest(fresh, page([2, 1]));
    expect(ids(fresh)).toEqual([-3, 2, 1]);
  });
});

describe("loaded messages read again after a lost connection", () => {
  const ofIds = (data: MessagePages) => data.pages.map((p) => p.items.map((m) => m.id));

  test("replace the loaded ones of the range read, take out those gone, and keep the pages and their cursors", () => {
    const data = loaded(page([10, 9, 8], 8), page([7, 6, 5], 5), page([4, 3, 2], 2));
    const edited = message(6, "edited");
    // As read with before=8: 6 changed, 7 is gone, and 4 is part of the page now.
    replaceRange(data, [edited, message(5), message(4)], 4, 8);
    expect(ofIds(data)).toEqual([[10, 9, 8], [6, 5], [4, 3, 2]]);
    expect(data.pages[1].items[0].content).toBe("edited");
    expect(data.pages.map((p) => p.nextBefore)).toEqual([8, 5, 2]);
    // Outside the range nothing changes, though the page holds nothing of it.
    replaceRange(data, [], 9, 10);
    expect(ids(data)).toEqual([10, 8, 6, 5, 4, 3, 2]);
  });

  test("add nothing that is not among the loaded ones, but one that lies among them goes in its place", () => {
    const data = loaded(page([10, 9, 8], 8), page([6, 5], 5));
    // Read with before=8 and more messages than were loaded: 7 is back (shown again), 4 and 3 are older than any loaded.
    replaceRange(data, [message(7), message(6), message(5), message(4), message(3)], 3, 8);
    expect(ofIds(data)).toEqual([[10, 9, 8], [7, 6, 5]]);
    expect(data.pages[1].nextBefore).toBe(5);
  });

  test("tell the last page there is nothing older when the range reaches the first message", () => {
    const data = loaded(page([10, 9, 8], 8), page([7, 6, 5], 5));
    replaceRange(data, [message(7)], null, 8);
    expect(ofIds(data)).toEqual([[10, 9, 8], [7]]);
    expect(data.pages[1].nextBefore).toBeNull();
  });

  test("keep the messages on their way last and those refused where they were written", () => {
    const data = loaded(page([10, 9, 8], 8), page([7, 6, 5], 5));
    addUnconfirmed(data, { ...message(-1, "refused"), clientMessageId: "a", afterId: 6, failed: true } as UnconfirmedMessage);
    addUnconfirmed(data, { ...message(-2, "sending"), clientMessageId: "b" } as UnconfirmedMessage);
    expect(ids(data)).toEqual([-2, 10, 9, 8, 7, -1, 6, 5]);
    // 6, which the refused one was written after, is gone; 7 changed.
    replaceRange(data, [message(7, "edited"), message(5)], 5, 8);
    expect(ids(data)).toEqual([-2, 10, 9, 8, 7, -1, 5]);
    expect(data.pages[1].items[0].content).toBe("edited");
  });

  test("start from the newest loaded, or around the message a window with many pages was opened at", () => {
    expect(resyncStart(loaded(page([10, 9], 9), page([8, 7], 7)), 5)).toBe(11);
    expect(resyncStart(loaded(page([])), 5)).toBeNull();
    // A window: its first page ends at the cursor of the newer ones.
    expect(resyncStart(loaded(page([20, 19], 19, 20)), 5)).toBe(21);

    // Eight pages around 50 (its page the fifth): the five around it are read again, from where the second one ends.
    const ids8 = [70, 65, 60, 55, 50, 45, 40, 35];
    const window: MessagePages = {
      pages: ids8.map((id) => page([id, id - 1], id - 1, id)),
      pageParams: ids8.map((id, index) => (index < 4 ? { after: id } : index === 4 ? null : { before: id + 4 })),
    };
    expect(resyncStart(window, 5)).toBe(64);
    // Fewer pages than read at most: from the top.
    window.pages = window.pages.slice(0, 5);
    window.pageParams = window.pageParams.slice(0, 5);
    expect(resyncStart(window, 5)).toBe(71);
  });
});
