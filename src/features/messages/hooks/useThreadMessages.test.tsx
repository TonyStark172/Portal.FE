import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import { portalApi, type ChatMessageDto, type ChatMessagePage } from "@/shared/api/generated/portalApi";
import { emitHubSignal } from "@/shared/realtime/hub";
import { messagesApi } from "../api";
import { addUnconfirmed, type UnconfirmedMessage } from "../lib/messagePages";
import { useThreadMessages } from "./useThreadMessages";

afterEach(() => vi.restoreAllMocks());

const message = (id: number, content = `m${id}`) => ({ id, content, kind: "Text", clientMessageId: null }) as ChatMessageDto;
const pageOf = (ids: number[], nextBefore: number | null = null, nextAfter: number | null = null): ChatMessagePage => ({
  items: ids.map((id) => message(id)),
  nextBefore,
  nextAfter,
});

/** What the thread shows, as text a test can read, with the two things a reader can do to move in it. */
function Harness() {
  const thread = useThreadMessages(7, undefined);
  return (
    <div>
      <p data-testid="messages">{thread.messages.map((m) => `${m.id}:${m.content}`).join(" ")}</p>
      <p data-testid="around">{String(thread.around)}</p>
      <button type="button" onClick={() => thread.showAround(500)}>around 500</button>
      <button type="button" onClick={() => void thread.goToLatest()}>latest</button>
      <button type="button" onClick={() => void thread.older.fetchNextPage()}>older</button>
    </div>
  );
}

/** Serves the conversation's messages from `answers` (by query string, without the page size) and records what was asked. */
async function open(answers: Record<string, () => ChatMessagePage | ChatMessageDto | null>) {
  const asked: string[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const path = url.pathname.replace(/^.*\/api\/Conversations/, "");
    url.searchParams.delete("pageSize");
    const key = `${path}${url.search}`;
    asked.push(key);
    const answer = answers[key]?.();
    return answer ? Response.json(answer) : new Response(null, { status: 404 });
  });
  const store = makeStore();
  await render(
    <Provider store={store}>
      <Harness />
    </Provider>,
  );
  return { asked, store };
}

const shown = () => page.getByTestId("messages");

describe("the messages of an open thread", () => {
  test("take a new message in with one read of the latest page, whatever else is read again at that moment", async () => {
    let latest = pageOf([3, 2, 1]);
    const { asked, store } = await open({ "/7/messages": () => latest });
    await expect.element(shown()).toHaveTextContent("3:m3 2:m2 1:m1");

    latest = pageOf([4, 3, 2, 1]);
    // As the hub does it: the thread hears the signal, then the lists and details of conversations are invalidated.
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: 4 });
    store.dispatch(portalApi.util.invalidateTags(["Conversations"]));

    await expect.element(shown()).toHaveTextContent("4:m4 3:m3 2:m2 1:m1");
    expect(asked.filter((key) => key === "/7/messages")).toHaveLength(2);
  });

  test("read a changed message by itself when it is loaded but further back than the latest page", async () => {
    let latest = pageOf([30, 29, 5], 5);
    let old = message(5);
    const { asked } = await open({
      "/7/messages": () => latest,
      "/messages/5": () => old,
      "/messages/1": () => message(1),
    });
    await expect.element(shown()).toHaveTextContent("30:m30 29:m29 5:m5");

    // By now the latest page no longer reaches back to it.
    latest = pageOf([31, 30, 29], 29);
    old = message(5, "edited");
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: 5 });
    await expect.element(shown()).toHaveTextContent("31:m31 30:m30 29:m29 5:edited");
    expect(asked.filter((key) => key === "/messages/5")).toHaveLength(1);

    // One that is not loaded at all is nobody's business here.
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: 1 });
    await vi.waitUntil(() => asked.filter((key) => key === "/7/messages").length === 3);
    expect(asked).not.toContain("/messages/1");
  });

  test("ignore signals of other conversations and those that say nothing changed in the messages", async () => {
    const { asked } = await open({ "/7/messages": () => pageOf([3, 2, 1]) });
    await expect.element(shown()).toHaveTextContent("3:m3");

    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 8, messageId: 9 });
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7 });
    emitHubSignal({ kind: "Typing", broadcast: false, conversationId: 7, userId: 2 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toEqual(["/7/messages"]);
  });

  test("read the latest page again when signals may have been missed", async () => {
    let latest = pageOf([3, 2, 1]);
    await open({ "/7/messages": () => latest });
    await expect.element(shown()).toHaveTextContent("3:m3");

    latest = pageOf([5, 4, 3, 2, 1]);
    emitHubSignal({ kind: "Resync", broadcast: false });
    await expect.element(shown()).toHaveTextContent("5:m5 4:m4 3:m3 2:m2 1:m1");
  });

  test("show the messages around one that is not loaded, in one read, and go back to the latest", async () => {
    const { asked } = await open({
      "/7/messages": () => pageOf([900, 899], 899),
      "/7/messages?around=500": () => pageOf([501, 500, 499], 499, 501),
    });
    await expect.element(shown()).toHaveTextContent("900:m900 899:m899");

    await page.getByRole("button", { name: "around 500" }).click();
    await expect.element(shown()).toHaveTextContent("501:m501 500:m500 499:m499");
    await expect.element(page.getByTestId("around")).toHaveTextContent("500");
    expect(asked).toContain("/7/messages?around=500");

    // A new message while in the window is not part of it.
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: 901 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(shown()).toHaveTextContent("501:m501 500:m500 499:m499");

    await page.getByRole("button", { name: "latest" }).click();
    await expect.element(shown()).toHaveTextContent("900:m900 899:m899");
    await expect.element(page.getByTestId("around")).toHaveTextContent("null");
  });
});

describe("the messages of an open thread after a lost connection", () => {
  const older = () => page.getByRole("button", { name: "older" }).click();
  const resync = () => emitHubSignal({ kind: "Resync", broadcast: false });
  const readsBefore = (asked: string[]) => asked.filter((key) => key.startsWith("/7/messages?before="));

  test("correct older loaded messages edited, recalled or removed meanwhile, and still merge the latest page", async () => {
    let latest = pageOf([6, 5, 4], 4);
    let earlier = pageOf([3, 2, 1]);
    const { asked } = await open({ "/7/messages": () => latest, "/7/messages?before=4": () => earlier });
    await expect.element(shown()).toHaveTextContent("6:m6 5:m5 4:m4");
    await older();
    await expect.element(shown()).toHaveTextContent("6:m6 5:m5 4:m4 3:m3 2:m2 1:m1");

    // While disconnected: 7 came, 3 was edited, 1 recalled, 2 removed.
    latest = pageOf([7, 6, 5, 4], 4);
    earlier = { items: [message(3, "edited"), message(1, "recalled")], nextBefore: null, nextAfter: null };
    resync();
    await expect.element(shown()).toHaveTextContent("7:m7 6:m6 5:m5 4:m4 3:edited 1:recalled");
    expect(readsBefore(asked)).toEqual(["/7/messages?before=4", "/7/messages?before=4"]);
  });

  test("keep the messages still on their way last and those refused in their places", async () => {
    let earlier = pageOf([3, 2, 1]);
    const { store } = await open({ "/7/messages": () => pageOf([6, 5, 4], 4), "/7/messages?before=4": () => earlier });
    await expect.element(shown()).toHaveTextContent("6:m6");
    await older();
    await expect.element(shown()).toHaveTextContent("1:m1");
    store.dispatch(
      messagesApi.util.updateQueryData("getChatMessagePages", { conversationId: 7, around: null }, (data) => {
        addUnconfirmed(data, { ...message(-1, "refused"), clientMessageId: "a", afterId: 2, failed: true } as UnconfirmedMessage);
        addUnconfirmed(data, { ...message(-2, "sending"), clientMessageId: "b" } as UnconfirmedMessage);
      }),
    );
    await expect.element(shown()).toHaveTextContent("-2:sending 6:m6 5:m5 4:m4 3:m3 -1:refused 2:m2 1:m1");

    earlier = { items: [message(3, "edited"), message(1)], nextBefore: null, nextAfter: null };
    resync();
    await expect.element(shown()).toHaveTextContent("-2:sending 6:m6 5:m5 4:m4 3:edited -1:refused 1:m1");
  });

  test("read the pages again once more at most however many times the connection comes back meanwhile", async () => {
    const { asked } = await open({ "/7/messages": () => pageOf([6, 5, 4], 4), "/7/messages?before=4": () => pageOf([3, 2, 1]) });
    await expect.element(shown()).toHaveTextContent("6:m6");
    await older();
    await expect.element(shown()).toHaveTextContent("1:m1");
    const before = asked.length;

    resync();
    resync();
    resync();
    await vi.waitUntil(() => readsBefore(asked).length === 3);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // Twice the latest page and the older one: the first resync, and one more for those that came meanwhile.
    expect(asked.slice(before).sort()).toEqual(["/7/messages", "/7/messages", "/7/messages?before=4", "/7/messages?before=4"]);
  });

  test("read only a few pages again when many are loaded: the newest", async () => {
    const answers: Record<string, () => ChatMessagePage> = { "/7/messages": () => pageOf([10], 10) };
    for (let id = 9; id >= 1; id--) answers[`/7/messages?before=${id + 1}`] = () => pageOf([id], id === 1 ? null : id);
    const { asked } = await open(answers);
    await expect.element(shown()).toHaveTextContent("10:m10");
    for (let id = 9; id >= 3; id--) {
      await older();
      await expect.element(shown()).toHaveTextContent(`${id}:m${id}`);
    }
    const before = asked.length;

    resync();
    await vi.waitUntil(() => asked.length - before === 5);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(asked.slice(before)).toEqual(["/7/messages", "/7/messages?before=10", "/7/messages?before=9", "/7/messages?before=8", "/7/messages?before=7"]);
  });

  test("read a window around a message again from its newest message, without the latest page", async () => {
    let window = pageOf([501, 500, 499], 499, 501);
    const { asked } = await open({
      "/7/messages": () => pageOf([900, 899], 899),
      "/7/messages?around=500": () => window,
      "/7/messages?before=502": () => window,
    });
    await expect.element(shown()).toHaveTextContent("900:m900");
    await page.getByRole("button", { name: "around 500" }).click();
    await expect.element(shown()).toHaveTextContent("501:m501 500:m500 499:m499");
    const before = asked.length;

    window = { items: [message(501), message(499)], nextBefore: 498, nextAfter: null };
    resync();
    await expect.element(shown()).toHaveTextContent("501:m501 499:m499");
    expect(asked.slice(before)).toEqual(["/7/messages?before=502"]);
  });

  test("are not read again on an ordinary signal", async () => {
    let latest = pageOf([6, 5, 4], 4);
    const { asked } = await open({ "/7/messages": () => latest, "/7/messages?before=4": () => pageOf([3, 2, 1]) });
    await expect.element(shown()).toHaveTextContent("6:m6");
    await older();
    await expect.element(shown()).toHaveTextContent("1:m1");

    latest = pageOf([7, 6, 5, 4], 4);
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: 7 });
    emitHubSignal({ kind: "Messages", broadcast: true, conversationId: null });
    await expect.element(shown()).toHaveTextContent("7:m7 6:m6");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(readsBefore(asked)).toEqual(["/7/messages?before=4"]);
  });
});

describe("the messages of an open thread that delete themselves", () => {
  const older = () => page.getByRole("button", { name: "older" }).click();
  const readsBefore = (asked: string[]) => asked.filter((key) => key.startsWith("/7/messages?before="));

  test("are read again, older loaded pages too, when the hub says many messages went at once", async () => {
    let latest = pageOf([6, 5, 4], 4);
    let earlier = pageOf([3, 2, 1]);
    const { asked } = await open({ "/7/messages": () => latest, "/7/messages?before=4": () => earlier });
    await expect.element(shown()).toHaveTextContent("6:m6 5:m5 4:m4");
    await older();
    await expect.element(shown()).toHaveTextContent("6:m6 5:m5 4:m4 3:m3 2:m2 1:m1");

    // Deleted by the server's expiry pass: 5 and 2.
    latest = pageOf([6, 4], 4);
    earlier = pageOf([3, 1]);
    emitHubSignal({ kind: "Messages", broadcast: false, conversationId: 7, messageId: null, many: true });
    await expect.element(shown()).toHaveTextContent(/^6:m6 4:m4 3:m3 1:m1$/);
    expect(readsBefore(asked)).toEqual(["/7/messages?before=4", "/7/messages?before=4"]);
  });

  test("leave as their time comes, without a read", async () => {
    const soon = new Date(Date.now() + 400).toISOString();
    const later = new Date(Date.now() + 60 * 60_000).toISOString();
    const expiring = (id: number, expiresAt: string | null) => ({ ...message(id), expiresAt });
    const { asked } = await open({
      "/7/messages": () => ({ items: [expiring(3, later), expiring(2, soon), expiring(1, null)], nextBefore: null, nextAfter: null }),
    });
    await expect.element(shown()).toHaveTextContent(/^3:m3 2:m2 1:m1$/);
    const reads = asked.length;
    await expect.element(shown()).toHaveTextContent(/^3:m3 1:m1$/);
    expect(asked.length).toBe(reads);
  });

  test("never show one whose time has come already", async () => {
    const gone = { ...message(2), expiresAt: new Date(Date.now() - 1000).toISOString() };
    await open({ "/7/messages": () => ({ items: [message(3), gone, message(1)], nextBefore: null, nextAfter: null }) });
    await expect.element(shown()).toHaveTextContent(/^3:m3 1:m1$/);
  });
});
