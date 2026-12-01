import "@/app/globals.css";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { UnreadBadge } from "./UnreadBadge";

/** The badge as drawn: its size, and where the digit's ink sits from the badge's centre (by its brightness). */
async function measure(label: string) {
  // On the accent itself, so the badge's corners read as badge and only the digit is brighter.
  const screen = await render(<div data-testid={`host-${label}`} className="inline-block bg-accent p-1"><UnreadBadge label={label} srLabel="Chưa đọc" /></div>);
  const badge = screen.getByTestId(`host-${label}`).element().firstElementChild as HTMLElement;
  const { width, height } = badge.getBoundingClientRect();
  const base64 = await page.screenshot({ element: badge, save: false });
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  const luminance = (i: number) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  const background = luminance(0);
  let weight = 0, sumX = 0;
  for (let y = 0; y < bitmap.height; y++)
    for (let x = 0; x < bitmap.width; x++) {
      const ink = Math.max(0, luminance((y * bitmap.width + x) * 4) - background);
      weight += ink;
      sumX += ink * (x + 0.5);
    }
  const scale = bitmap.width / width;
  return { width, height, offset: (sumX / weight - bitmap.width / 2) / scale };
}

test("a single digit sits in a round badge", async () => {
  for (const label of ["1", "5"]) {
    const { width, height } = await measure(label);
    expect(width, label).toBe(16);
    expect(height, label).toBe(16);
  }
});

test("a 1 reads as centred: its ink sits where the other digits' does", async () => {
  // Inter's 1 has its flag on the left and its stem on the right, so unadjusted its ink lies about half a pixel further
  // right than a 2's, 5's or 8's. All of them sit a quarter pixel or so right of the exact middle as the text is drawn.
  const others = [];
  for (const label of ["2", "5", "8"]) others.push((await measure(label)).offset);
  const usual = others.reduce((sum, offset) => sum + offset, 0) / others.length;
  const { offset } = await measure("1");
  expect(Math.abs(offset - usual)).toBeLessThan(0.15);
});

test("more than one character widens the badge into a pill", async () => {
  const { width, height } = await measure("99+");
  expect(height).toBe(16);
  expect(width).toBeGreaterThan(16);
});
