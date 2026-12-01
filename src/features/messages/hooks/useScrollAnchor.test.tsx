import { useRef } from "react";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { useScrollAnchor } from "./useScrollAnchor";

type Row = { id: number; height: number };

/** A thread in miniature: rows newest first in a 300px column-reverse scroller, as ConversationThread lays them out. */
function Thread({ rows, stickToBottom }: { rows: Row[]; stickToBottom: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useScrollAnchor(scroller, list, { stickToBottom }, [rows]);
  return (
    <div ref={scroller} data-testid="scroller" style={{ height: 300, overflowY: "auto", display: "flex", flexDirection: "column-reverse" }}>
      <div ref={list} style={{ display: "flex", flexDirection: "column-reverse", flexShrink: 0 }}>
        {rows.map((row) => (
          <div key={row.id} data-message-id={row.id} style={{ height: row.height, flexShrink: 0 }}>
            {row.id}
          </div>
        ))}
      </div>
    </div>
  );
}

const rowsFrom = (newest: number, oldest: number, height = 50): Row[] =>
  Array.from({ length: newest - oldest + 1 }, (_, i) => ({ id: newest - i, height }));
const frames = async (count = 2) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
};
const scrollerEl = () => document.querySelector<HTMLElement>("[data-testid=scroller]")!;
const rowEl = (id: number) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
const topOf = (id: number) => rowEl(id).getBoundingClientRect().top - scrollerEl().getBoundingClientRect().top;

/** The row at the top of the view, after the reader scrolled to `scrollTop` and the anchor was taken. */
async function scrolledTo(scrollTop: number) {
  scrollerEl().scrollTop = scrollTop;
  await frames();
  const view = scrollerEl().getBoundingClientRect();
  const first = [...document.querySelectorAll<HTMLElement>("[data-message-id]")]
    .filter((row) => row.getBoundingClientRect().bottom > view.top)
    .at(-1)!;
  return Number(first.dataset.messageId);
}

describe("the place of a reader who has scrolled up", () => {
  test("is kept when newer messages are added under it, without the browser's own anchoring", async () => {
    const screen = await render(<Thread rows={rowsFrom(40, 1)} stickToBottom={false} />);
    expect(scrollerEl().style.overflowAnchor).toBe("none");
    const anchor = await scrolledTo(-620);
    const before = topOf(anchor);

    await screen.rerender(<Thread rows={rowsFrom(45, 1)} stickToBottom={false} />);
    await frames();
    expect(topOf(anchor)).toBeCloseTo(before, 0);
  });

  test("is kept when a message under it grows (an image, a reaction), with no new message", async () => {
    await render(<Thread rows={rowsFrom(40, 1)} stickToBottom={false} />);
    const anchor = await scrolledTo(-620);
    const before = topOf(anchor);

    rowEl(38).style.height = "250px";
    await frames();
    expect(topOf(anchor)).toBeCloseTo(before, 0);
  });

  test("moves with the reader's own scroll when content changes before the anchor is taken again", async () => {
    await render(<Thread rows={rowsFrom(40, 1)} stickToBottom={false} />);
    const anchor = await scrolledTo(-620);
    const before = topOf(anchor);

    // In one go, before the next frame: the reader scrolls 100px further up and a message under them grows.
    scrollerEl().scrollTop -= 100;
    rowEl(38).style.height = "150px";
    await frames();
    expect(topOf(anchor)).toBeCloseTo(before + 100, 0);
  });

  test("is not held at the latest messages: new ones push the view up, as at the bottom of any chat", async () => {
    const screen = await render(<Thread rows={rowsFrom(40, 1)} stickToBottom />);
    await frames();
    expect(scrollerEl().scrollTop).toBe(0);

    await screen.rerender(<Thread rows={rowsFrom(41, 1)} stickToBottom />);
    await frames();
    expect(scrollerEl().scrollTop).toBe(0);
    expect(topOf(41)).toBeCloseTo(250, 0);
  });

  test("is kept at the bottom of a window further back, where newer messages still load under it", async () => {
    const screen = await render(<Thread rows={rowsFrom(40, 1)} stickToBottom={false} />);
    await frames();
    const before = topOf(40);

    await screen.rerender(<Thread rows={rowsFrom(50, 1)} stickToBottom={false} />);
    await frames();
    expect(topOf(40)).toBeCloseTo(before, 0);
  });
});
