import { useRef } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useReadOnSight } from "./useReadOnSight";

afterEach(() => vi.restoreAllMocks());

/** Rows 1–20 (oldest at the top), 100px each, in a 300px box scrolled to the bottom: 18, 19 and 20 are in view. */
function Harness({ unreadIds, readUpTo, read }: { unreadIds: number[]; readUpTo: number; read: (upTo: number) => Promise<unknown> }) {
  const scroller = useRef<HTMLDivElement>(null);
  useReadOnSight(scroller, unreadIds, readUpTo, read);
  return (
    <div ref={scroller} data-testid="scroller" style={{ height: 300, overflowY: "auto" }}>
      {Array.from({ length: 20 }, (_, i) => (
        <div key={i} data-message-id={i + 1} style={{ height: 100 }}>{i + 1}</div>
      ))}
    </div>
  );
}

/** Whether the page is in front and focused, as the test says. */
function looking(initially: boolean) {
  let focused = initially;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (focused ? "visible" : "hidden"));
  return (value: boolean) => {
    focused = value;
    document.dispatchEvent(new Event("visibilitychange"));
  };
}

/** A `read` whose requests the test answers one by one. */
function controlledRead() {
  const asked: number[] = [];
  const answers: (() => void)[] = [];
  const read = vi.fn((upTo: number) => {
    asked.push(upTo);
    return new Promise<void>((resolve) => answers.push(resolve));
  });
  return { read, asked, answer: (index: number) => answers[index]() };
}

const scrollToBottom = () => {
  const box = document.querySelector<HTMLElement>("[data-testid=scroller]")!;
  box.scrollTop = box.scrollHeight;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

const ALL = Array.from({ length: 10 }, (_, i) => i + 11);

describe("marking read what is seen", () => {
  test("asks for the newest unread row in view, not further", async () => {
    looking(true);
    const { read, asked } = controlledRead();
    // Rows 11–20 are unread; at the top, only rows 1–3 are in view.
    await render(<Harness unreadIds={ALL} readUpTo={10} read={read} />);
    await settle();
    expect(asked).toEqual([]);

    document.querySelector<HTMLElement>("[data-testid=scroller]")!.scrollTop = 1200;
    // Rows 13–15 are in view.
    await vi.waitUntil(() => asked.length === 1);
    expect(asked).toEqual([15]);
  });

  test("keeps one request at a time, and asks once more with the newest seen meanwhile; never again for what is read", async () => {
    looking(true);
    const { read, asked, answer } = controlledRead();
    await render(<Harness unreadIds={ALL} readUpTo={10} read={read} />);
    const box = document.querySelector<HTMLElement>("[data-testid=scroller]")!;
    box.scrollTop = 1200;
    await vi.waitUntil(() => asked.length === 1);

    box.scrollTop = 1500;
    await settle();
    scrollToBottom();
    await settle();
    // Still on its way: nothing more yet.
    expect(asked).toEqual([15]);

    answer(0);
    await vi.waitUntil(() => asked.length === 2);
    expect(asked).toEqual([15, 20]);
    answer(1);
    await settle();

    // Scrolled back up and down: nothing seen is newer than what is read.
    box.scrollTop = 1200;
    await settle();
    scrollToBottom();
    await settle();
    expect(asked).toEqual([15, 20]);
  });

  test("asks nothing while the page is not looked at, and marks what is in view once it is", async () => {
    const look = looking(false);
    const { read, asked } = controlledRead();
    await render(<Harness unreadIds={ALL} readUpTo={10} read={read} />);
    scrollToBottom();
    await settle();
    expect(asked).toEqual([]);

    look(true);
    await vi.waitUntil(() => asked.length === 1);
    expect(asked).toEqual([20]);
  });

  test("asks nothing for rows read already", async () => {
    looking(true);
    const { read, asked } = controlledRead();
    await render(<Harness unreadIds={[]} readUpTo={20} read={read} />);
    scrollToBottom();
    await settle();
    expect(asked).toEqual([]);
  });
});
