import { afterEach, describe, expect, test, vi } from "vitest";
import { makeStore } from "@/core/store";
import type { ChatMessageDto, ChatMessagePage, SendChatMessageCommand } from "@/shared/api/generated/portalApi";
import { messagesApi } from "../api";
import { distinctMessages } from "./messagePages";
import { discardMessage, outboxStatus, resetOutbox, retryMessage, sendMessage } from "./outbox";

afterEach(() => {
  resetOutbox();
  vi.restoreAllMocks();
});

const message = (id: number, content = `m${id}`, clientMessageId: string | null = null) =>
  ({ id, conversationId: 1, kind: "Text", senderId: 7, content, attachments: [], reactions: [], replyTo: null, clientMessageId }) as unknown as ChatMessageDto;

/**
 * A store with conversation 1's latest messages (10 and 9) loaded, where each message sent waits for the test to
 * answer it: `answer(i, status)` answers the i-th request (200 with the server's copy, numbered from 11, or the status).
 */
async function setUp() {
  const sent: SendChatMessageCommand[] = [];
  const pending: ((status: number) => void)[] = [];
  let nextId = 11;
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const request = input as Request;
    if (request.method === "POST" && request.url.endsWith("/api/Conversations/1/messages")) {
      const body = (await request.json()) as SendChatMessageCommand;
      sent.push(body);
      return new Promise<Response>((resolve) =>
        pending.push((status) =>
          resolve(status === 200 ? Response.json(message(nextId++, body.content, body.clientMessageId ?? null)) : new Response(null, { status })),
        ),
      );
    }
    if (request.url.includes("/api/Conversations/1/messages")) {
      return Response.json({ items: [message(10), message(9)], nextBefore: null, nextAfter: null } satisfies ChatMessagePage);
    }
    return new Response(null, { status: 204 });
  });
  const store = makeStore();
  await store.dispatch(messagesApi.endpoints.getChatMessagePages.initiate({ conversationId: 1, around: null }));
  /** What the thread shows, newest first: unconfirmed ones as their text and "…", the others as id:text. */
  const shown = () => {
    const data = messagesApi.endpoints.getChatMessagePages.select({ conversationId: 1, around: null })(store.getState() as never).data;
    return distinctMessages(data?.pages).map((m) => (m.id < 0 ? `${m.content}…` : `${m.id}:${m.content}`));
  };
  const answer = async (index: number, status = 200) => {
    await vi.waitUntil(() => pending.length > index);
    pending[index](status);
  };
  const send = (content: string) =>
    sendMessage(store.dispatch, { conversationId: 1, senderId: 7, content, replyTo: null, attachments: [] });
  return { dispatch: store.dispatch, sent, answer, shown, send };
}

describe("a message sent", () => {
  test("shows at once, on its way, and is replaced by the server's copy when it answers", async () => {
    const { sent, answer, shown, send } = await setUp();
    const local = send("Chào");
    expect(local.id).toBeLessThan(0);
    expect(shown()).toEqual(["Chào…", "10:m10", "9:m9"]);
    expect(outboxStatus(local.clientMessageId)).toBe("sending");

    await answer(0);
    await vi.waitUntil(() => shown()[0] === "11:Chào");
    expect(shown()).toEqual(["11:Chào", "10:m10", "9:m9"]);
    expect(outboxStatus(local.clientMessageId)).toBeNull();
    expect(sent[0]).toMatchObject({ content: "Chào", clientMessageId: local.clientMessageId, attachmentIds: [], replyToId: null });
  });

  test("refused, stays marked; sent again, it goes with the same clientMessageId and is replaced", async () => {
    const { dispatch, sent, answer, shown, send } = await setUp();
    const local = send("Chào");
    await answer(0, 500);
    await vi.waitUntil(() => outboxStatus(local.clientMessageId) === "failed");
    expect(shown()).toEqual(["Chào…", "10:m10", "9:m9"]);

    retryMessage(dispatch, local.clientMessageId!);
    expect(outboxStatus(local.clientMessageId)).toBe("sending");
    await answer(1);
    await vi.waitUntil(() => shown()[0] === "11:Chào");
    expect(shown()).toEqual(["11:Chào", "10:m10", "9:m9"]);
    expect(sent.map((body) => body.clientMessageId)).toEqual([local.clientMessageId, local.clientMessageId]);
    expect(outboxStatus(local.clientMessageId)).toBeNull();
  });

  test("carries its mentions: shown with them at once, sent with them, and again with them when retried", async () => {
    const { dispatch, sent, answer } = await setUp();
    const mentions = [{ userId: 2, offset: 0, length: 4 }];
    const local = sendMessage(dispatch, { conversationId: 1, senderId: 7, content: "@Lan ơi", replyTo: null, attachments: [], mentions });
    expect(local.mentions).toEqual(mentions);
    await answer(0, 500);
    await vi.waitUntil(() => outboxStatus(local.clientMessageId) === "failed");
    retryMessage(dispatch, local.clientMessageId!);
    await answer(1);
    expect(sent.map((body) => body.mentions)).toEqual([mentions, mentions]);
  });

  test("without mentions given, says so with an empty list", async () => {
    const { sent, answer, send } = await setUp();
    expect(send("Chào").mentions).toEqual([]);
    await answer(0);
    expect(sent[0].mentions).toEqual([]);
  });

  test("refused and thrown away, leaves the thread and is never sent again", async () => {
    const { dispatch, sent, answer, shown, send } = await setUp();
    const local = send("Chào");
    await answer(0, 500);
    await vi.waitUntil(() => outboxStatus(local.clientMessageId) === "failed");

    discardMessage(dispatch, local.clientMessageId!);
    expect(shown()).toEqual(["10:m10", "9:m9"]);
    expect(outboxStatus(local.clientMessageId)).toBeNull();
    // Retrying what is gone does nothing.
    retryMessage(dispatch, local.clientMessageId!);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sent).toHaveLength(1);
  });
});

describe("messages sent one after another", () => {
  test("go out in order, each once the one before is answered; one refused does not hold up the rest", async () => {
    const { sent, answer, shown, send } = await setUp();
    const first = send("Một");
    send("Hai");
    send("Ba");
    expect(shown()).toEqual(["Ba…", "Hai…", "Một…", "10:m10", "9:m9"]);

    await vi.waitUntil(() => sent.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sent.map((body) => body.content)).toEqual(["Một"]);

    await answer(0, 500);
    await vi.waitUntil(() => sent.length === 2);
    expect(sent[1].content).toBe("Hai");
    await answer(1);
    await vi.waitUntil(() => sent.length === 3);
    expect(sent[2].content).toBe("Ba");
    await answer(2);
    await vi.waitUntil(() => !shown().includes("Ba…"));

    // As on Telegram, the refused one stays where it was written, before those written after it.
    expect(shown()).toEqual(["12:Ba", "11:Hai", "Một…", "10:m10", "9:m9"]);
    expect(outboxStatus(first.clientMessageId)).toBe("failed");
  });

  test("one refused, sent again, is written anew: it goes last, and stays there once the server has it", async () => {
    const { dispatch, answer, shown, send } = await setUp();
    const first = send("Một");
    await answer(0, 500);
    await vi.waitUntil(() => outboxStatus(first.clientMessageId) === "failed");
    send("Hai");
    await answer(1);
    await vi.waitUntil(() => shown()[0] === "11:Hai");
    expect(shown()).toEqual(["11:Hai", "Một…", "10:m10", "9:m9"]);

    retryMessage(dispatch, first.clientMessageId!);
    expect(shown()).toEqual(["Một…", "11:Hai", "10:m10", "9:m9"]);
    await answer(2);
    await vi.waitUntil(() => shown()[0] === "12:Một");
    expect(shown()).toEqual(["12:Một", "11:Hai", "10:m10", "9:m9"]);
  });
});
