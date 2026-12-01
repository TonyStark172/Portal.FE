import { afterEach, describe, expect, test, vi } from "vitest";
import { renderHook } from "vitest-browser-react";
import { emitHubSignal, setHubConnection } from "@/shared/realtime/hub";
import { useTypingNotifier, useTypingUsers } from "./useTyping";

afterEach(() => {
  setHubConnection(null);
  vi.useRealTimers();
});

const typing = (conversationId: number, userId: number) => emitHubSignal({ kind: "Typing", broadcast: false, conversationId, userId });
const stopped = (conversationId: number, userId: number) =>
  emitHubSignal({ kind: "TypingStopped", broadcast: false, conversationId, userId });

describe("who is typing", () => {
  test("someone shows once they start typing in the conversation, and not in another one", async () => {
    const here = await renderHook(() => useTypingUsers(4, "10:1"));
    const elsewhere = await renderHook(() => useTypingUsers(5, "20:1"));

    await here.act(() => typing(4, 2));

    expect(here.result.current).toEqual([2]);
    expect(elsewhere.result.current).toEqual([]);
  });

  test("someone who stops typing stops showing at once", async () => {
    const { result, act } = await renderHook(() => useTypingUsers(4, "10:1"));
    await act(() => {
      typing(4, 2);
      typing(4, 3);
    });

    await act(() => stopped(4, 2));

    expect(result.current).toEqual([3]);
  });

  test("a typing signal shows for five seconds unless repeated", async () => {
    vi.useFakeTimers();
    const { result, act } = await renderHook(() => useTypingUsers(4, "10:1"));
    await act(() => typing(4, 2));

    await act(() => vi.advanceTimersByTime(4_000));
    await act(() => typing(4, 2));
    await act(() => vi.advanceTimersByTime(4_000));
    expect(result.current).toEqual([2]);

    await act(() => vi.advanceTimersByTime(1_500));
    expect(result.current).toEqual([]);
  });

  test("a new message from someone means they finished typing it, for every part of the page that shows them", async () => {
    let lastSenderKey = "10:1";
    const thread = await renderHook(() => useTypingUsers(4, lastSenderKey));
    const row = await renderHook(() => useTypingUsers(4, "10:1"));
    await thread.act(() => {
      typing(4, 2);
      typing(4, 3);
    });

    lastSenderKey = "11:2";
    await thread.rerender();

    expect(thread.result.current).toEqual([3]);
    expect(row.result.current).toEqual([3]);
  });
});

describe("telling the others the user is typing", () => {
  function connect() {
    const invoke = vi.fn(async () => undefined);
    setHubConnection({ invoke });
    return invoke;
  }

  test("tells them at most every few seconds while there is text", async () => {
    vi.useFakeTimers();
    const invoke = connect();
    const { result } = await renderHook(() => useTypingNotifier(4));

    result.current("h");
    result.current("he");
    vi.advanceTimersByTime(3_000);
    result.current("hel");

    expect(invoke.mock.calls).toEqual([["Typing", 4], ["Typing", 4]]);
  });

  test("once the text is emptied, says they stopped, once, and tells them again at once when typing resumes", async () => {
    const invoke = connect();
    const { result } = await renderHook(() => useTypingNotifier(4));

    result.current("h");
    result.current("");
    result.current("");
    result.current("h");

    expect(invoke.mock.calls).toEqual([["Typing", 4], ["StopTyping", 4], ["Typing", 4]]);
  });

  test("emptying text that was never typed says nothing", async () => {
    const invoke = connect();
    const { result } = await renderHook(() => useTypingNotifier(4));

    result.current("");

    expect(invoke).not.toHaveBeenCalled();
  });

  test("leaving the conversation while typing says they stopped there", async () => {
    const invoke = connect();
    let conversationId = 4;
    const { result, rerender, unmount } = await renderHook(() => useTypingNotifier(conversationId));
    result.current("h");

    conversationId = 5;
    await rerender();
    expect(invoke.mock.calls).toEqual([["Typing", 4], ["StopTyping", 4]]);

    result.current("h");
    await unmount();
    expect(invoke.mock.calls).toEqual([["Typing", 4], ["StopTyping", 4], ["Typing", 5], ["StopTyping", 5]]);
  });

  test("leaving without having typed says nothing", async () => {
    const invoke = connect();
    const { unmount } = await renderHook(() => useTypingNotifier(4));

    await unmount();

    expect(invoke).not.toHaveBeenCalled();
  });
});
