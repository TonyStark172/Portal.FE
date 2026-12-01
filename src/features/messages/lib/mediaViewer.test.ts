import { describe, expect, test } from "vitest";
import { clampView, fitSize, maxScale, thumbnailFrame, zoomAround } from "./mediaViewer";

describe("the geometry of the image viewer", () => {
  test("fits an image to the screen without ever drawing it larger than it is", () => {
    expect(fitSize({ width: 4000, height: 3000 }, { width: 800, height: 800 })).toEqual({ width: 800, height: 600 });
    expect(fitSize({ width: 1000, height: 2000 }, { width: 800, height: 800 })).toEqual({ width: 400, height: 800 });
    expect(fitSize({ width: 200, height: 100 }, { width: 800, height: 800 })).toEqual({ width: 200, height: 100 });
  });

  test("lets an image be zoomed at least four times, or to its own pixels", () => {
    expect(maxScale({ width: 400, height: 300 }, { width: 400, height: 300 })).toBe(4);
    expect(maxScale({ width: 8000, height: 6000 }, { width: 800, height: 600 })).toBe(10);
  });

  test("keeps the image within the screen: centred while smaller than it, never pulled beyond its edges", () => {
    const fitted = { width: 800, height: 600 };
    const stage = { width: 1000, height: 800 };
    // Smaller than the screen: back in the middle.
    expect(clampView({ scale: 1, x: 300, y: -200 }, fitted, stage, 4)).toEqual({ scale: 1, x: 0, y: 0 });
    // Twice the size (1600 × 1200): its edges reach 300 px and 200 px beyond the screen's.
    expect(clampView({ scale: 2, x: 5000, y: -5000 }, fitted, stage, 4)).toEqual({ scale: 2, x: 300, y: -200 });
    // The scale within bounds.
    expect(clampView({ scale: 9, x: 0, y: 0 }, fitted, stage, 4).scale).toBe(4);
    expect(clampView({ scale: 0.2, x: 0, y: 0 }, fitted, stage, 4).scale).toBe(1);
  });

  test("zooms around a point, which stays where it is on the screen", () => {
    const view = zoomAround({ scale: 1, x: 0, y: 0 }, 2, { x: 100, y: -50 });
    expect(view).toEqual({ scale: 2, x: -100, y: 50 });
    // The point under the pointer: 100 px right of the image's centre, unzoomed; zoomed, still under the pointer.
    expect(view.x + 2 * 100).toBe(100);
  });

  test("starts the image from the thumbnail, covering it and cut to it", () => {
    // A square thumbnail of a 4:3 image, at the top left.
    const from = { left: 0, top: 0, width: 100, height: 100 };
    const to = { left: 100, top: 100, width: 400, height: 300 };
    const frame = thumbnailFrame(from, to, 12);
    expect(frame.transform).toBe("translate(-250px, -200px) scale(0.3333)");
    // 100 px of the thumbnail are 300 px of the image: 50 px cut off on each side, none above and below.
    expect(frame.clipPath).toBe("inset(0px 50px round 36px)");
  });
});
