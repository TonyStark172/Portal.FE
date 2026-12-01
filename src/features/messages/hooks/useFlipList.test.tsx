import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useFlipList } from "./useFlipList";

afterEach(() => vi.restoreAllMocks());

const ROW = 40;

/** A list of fixed-height rows in the given order, each a button, animated by the hook. */
function Harness({ ids, resetKey }: { ids: string[]; resetKey?: unknown }) {
  const listRef = useRef<HTMLUListElement>(null);
  useFlipList(listRef, resetKey);
  return (
    <ul ref={listRef} style={{ margin: 0, padding: 0, listStyle: "none" }}>
      {ids.map((id) => (
        <li key={id} data-flip-key={id} style={{ height: ROW }}>
          <button type="button">{id}</button>
        </li>
      ))}
    </ul>
  );
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-flip-key="${id}"]`)!;
const animationsOf = (id: string) => rowOf(id).getAnimations();
const firstFrame = (animation: Animation) => (animation.effect as KeyframeEffect).getKeyframes()[0].transform;
const allAnimations = () => document.getAnimations();

test("a row that moved slides from where it was, and the rows it passed slide too", async () => {
  const { rerender } = await render(<Harness ids={["a", "b", "c"]} />);

  await rerender(<Harness ids={["c", "a", "b"]} />);

  const [c] = animationsOf("c");
  expect(firstFrame(c)).toBe(`translateY(${2 * ROW}px)`);
  expect((c.effect as KeyframeEffect).getKeyframes()[1].transform).toBe("none");
  expect(firstFrame(animationsOf("a")[0])).toBe(`translateY(${-ROW}px)`);
  expect(firstFrame(animationsOf("b")[0])).toBe(`translateY(${-ROW}px)`);
});

test("nothing is animated on the first render", async () => {
  await render(<Harness ids={["a", "b", "c"]} />);

  expect(allAnimations()).toHaveLength(0);
});

test("nothing is animated when the user prefers reduced motion", async () => {
  vi.spyOn(MediaQueryList.prototype, "matches", "get").mockReturnValue(true);
  const { rerender } = await render(<Harness ids={["a", "b", "c"]} />);

  await rerender(<Harness ids={["c", "a", "b"]} />);

  expect(allAnimations()).toHaveLength(0);
});

test("nothing is animated when every row moved by the same amount, as when one is added above them", async () => {
  const { rerender } = await render(<Harness ids={["a", "b", "c"]} />);

  await rerender(<Harness ids={["new", "a", "b", "c"]} />);

  expect(allAnimations()).toHaveLength(0);
});

test("nothing is animated when rows are added at the end", async () => {
  const { rerender } = await render(<Harness ids={["a", "b"]} />);

  await rerender(<Harness ids={["a", "b", "c", "d"]} />);

  expect(allAnimations()).toHaveLength(0);
});

test("nothing is animated when the list is replaced (a new reset key)", async () => {
  const { rerender } = await render(<Harness ids={["a", "b", "c"]} resetKey="" />);

  await rerender(<Harness ids={["c", "a", "b"]} resetKey="lan" />);

  expect(allAnimations()).toHaveLength(0);
});

test("a row that is still sliding when it moves again starts from where it is drawn, not from where it was laid out", async () => {
  const { rerender } = await render(<Harness ids={["a", "b", "c"]} />);
  await rerender(<Harness ids={["c", "a", "b"]} />);
  // Hold every slide at its start: each row is drawn where it was before the move.
  const first = allAnimations();
  first.forEach((animation) => {
    animation.pause();
    animation.currentTime = 0;
  });
  const drawnBefore = ["a", "b", "c"].map((id) => rowOf(id).getBoundingClientRect().top);

  await rerender(<Harness ids={["a", "b", "c"]} />);

  expect(first.every((animation) => animation.playState === "idle")).toBe(true);
  const drawnAfter = ["a", "b", "c"].map((id) => rowOf(id).getBoundingClientRect().top);
  drawnAfter.forEach((top, i) => expect(top).toBeCloseTo(drawnBefore[i], 0));
});

test("a focused row keeps the focus when it moves", async () => {
  const { rerender } = await render(<Harness ids={["a", "b", "c"]} />);
  const button = rowOf("b").querySelector("button")!;
  button.focus();

  await rerender(<Harness ids={["b", "c", "a"]} />);
  await rerender(<Harness ids={["c", "a", "b"]} />);

  expect(document.activeElement).toBe(button);
});
