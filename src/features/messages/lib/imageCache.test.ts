import { afterEach, describe, expect, test, vi } from "vitest";
import {
  acquireImage,
  clearImageCache,
  IMAGE_NEAR,
  IMAGE_OPENED,
  IMAGE_VISIBLE,
  MAX_IDLE_BYTES,
  MAX_IDLE_IMAGES,
  MAX_PARALLEL_DOWNLOADS,
  peekImage,
  releaseImage,
  requestImage,
} from "./imageCache";

const login = {};
const blob = () => Promise.resolve(new Blob(["x"]));
/** Lets the queue start what it will (it starts downloads once the current task's requests are all in). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  clearImageCache();
  vi.restoreAllMocks();
});

/** A fake server: every download waits until the test answers it, and what was started (and aborted) is recorded. */
function server() {
  const started: string[] = [];
  const pending = new Map<string, { resolve: (blob: Blob) => void; reject: (error: unknown) => void; signal: AbortSignal }>();
  const load = (key: string) => (signal: AbortSignal) =>
    new Promise<Blob>((resolve, reject) => {
      started.push(key);
      pending.set(key, { resolve, reject, signal });
    });
  const answer = async (key: string, body: Blob = new Blob([key])) => {
    pending.get(key)!.resolve(body);
    await settle();
  };
  const fail = async (key: string) => {
    pending.get(key)!.reject(new Error("500"));
    await settle();
  };
  return { started, pending, load, answer, fail };
}

describe("the images of the conversations kept in the page", () => {
  test("are downloaded once, however many places show them", async () => {
    const load = vi.fn(blob);
    const first = await acquireImage(login, "/a", load);
    const second = await acquireImage(login, "/a", load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(peekImage(login, "/a")).toBe(first);
  });

  test("stay after their last user is gone, for the next one", async () => {
    const load = vi.fn(blob);
    const url = await acquireImage(login, "/a", load);
    releaseImage(login, "/a");
    expect(await acquireImage(login, "/a", load)).toBe(url);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("are tried again after a failed download", async () => {
    await expect(acquireImage(login, "/a", () => Promise.reject(new Error("404")))).rejects.toThrow("404");
    expect(peekImage(login, "/a")).toBeUndefined();
    await expect(acquireImage(login, "/a", blob)).resolves.toMatch(/^blob:/);
  });

  test("let go of the least recently used ones nobody shows, never of one in use", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const kept = await acquireImage(login, "/in-use", blob);
    for (let i = 0; i <= MAX_IDLE_IMAGES; i++) {
      await acquireImage(login, `/idle-${i}`, blob);
      releaseImage(login, `/idle-${i}`);
    }
    // One more than fits: the first idle one went.
    expect(peekImage(login, "/idle-0")).toBeUndefined();
    expect(peekImage(login, "/idle-1")).toBeDefined();
    expect(peekImage(login, "/in-use")).toBe(kept);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  test("let go of the least recently used ones nobody shows once they weigh too much, never of one in use", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const big = () => Promise.resolve(new Blob([new Uint8Array(Math.ceil(MAX_IDLE_BYTES / 2.5))]));
    // Heavier than the whole allowance, but shown: it stays, and does not count.
    const huge = await acquireImage(login, "/in-use", () => Promise.resolve(new Blob([new Uint8Array(MAX_IDLE_BYTES + 1)])));
    for (const key of ["/1", "/2"]) {
      await acquireImage(login, key, big);
      releaseImage(login, key);
    }
    expect(revoke).not.toHaveBeenCalled();

    await acquireImage(login, "/3", big);
    releaseImage(login, "/3");

    expect(peekImage(login, "/1")).toBeUndefined();
    expect(peekImage(login, "/2")).toBeDefined();
    expect(peekImage(login, "/3")).toBeDefined();
    expect(peekImage(login, "/in-use")).toBe(huge);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  test("are all dropped when another account signs in", async () => {
    const url = await acquireImage(login, "/a", blob);
    const other = {};
    expect(peekImage(other, "/a")).toBeUndefined();
    const again = await acquireImage(other, "/a", blob);
    expect(again).not.toBe(url);
    expect(peekImage(login, "/a")).toBeUndefined();
  });
});

describe("the queue of image downloads", () => {
  test(`downloads at most ${MAX_PARALLEL_DOWNLOADS} images at once, the next one as soon as one is done`, async () => {
    const { started, load, answer, fail } = server();
    const keys = Array.from({ length: MAX_PARALLEL_DOWNLOADS + 3 }, (_, i) => `/${i}`);
    for (const key of keys) requestImage(login, key, load(key));
    await settle();
    expect(started).toEqual(keys.slice(0, MAX_PARALLEL_DOWNLOADS));

    await answer("/0");
    expect(started).toEqual(keys.slice(0, MAX_PARALLEL_DOWNLOADS + 1));
    // A failure frees its place as well.
    await fail("/1");
    expect(started).toEqual(keys.slice(0, MAX_PARALLEL_DOWNLOADS + 2));
  });

  test("downloads what was opened first, then what is on the screen, then what is only near it, each in the order it came", async () => {
    const { started, load } = server();
    const order: [string, number][] = [
      ["/near-1", IMAGE_NEAR],
      ["/near-2", IMAGE_NEAR],
      ["/near-3", IMAGE_NEAR],
      ["/visible-1", IMAGE_VISIBLE],
      ["/visible-2", IMAGE_VISIBLE],
      ["/near-4", IMAGE_NEAR],
      ["/opened", IMAGE_OPENED],
    ];
    for (const [key, priority] of order) requestImage(login, key, load(key), priority);
    await settle();
    expect(started).toEqual(["/opened", "/visible-1", "/visible-2", "/near-1", "/near-2", "/near-3", "/near-4"].slice(0, MAX_PARALLEL_DOWNLOADS));
  });

  test("ranks a waiting image again when it comes onto the screen or leaves it", async () => {
    const { started, load, answer } = server();
    const busy = Array.from({ length: MAX_PARALLEL_DOWNLOADS }, (_, i) => `/busy-${i}`);
    for (const key of busy) requestImage(login, key, load(key));
    const first = requestImage(login, "/first", load("/first"), IMAGE_NEAR);
    requestImage(login, "/second", load("/second"), IMAGE_NEAR);
    const third = requestImage(login, "/third", load("/third"), IMAGE_VISIBLE);
    await settle();

    // Scrolled: the third one went below the screen (it now waits behind those near it already), the first came onto it.
    third.setPriority(IMAGE_NEAR);
    first.setPriority(IMAGE_VISIBLE);
    await answer("/busy-0");
    await answer("/busy-1");
    await answer("/busy-2");
    expect(started.slice(MAX_PARALLEL_DOWNLOADS)).toEqual(["/first", "/second", "/third"]);
  });

  test("an image wanted in two places is downloaded once, at the more urgent of the two ranks", async () => {
    const { started, load } = server();
    const busy = Array.from({ length: MAX_PARALLEL_DOWNLOADS - 1 }, (_, i) => `/busy-${i}`);
    for (const key of busy) requestImage(login, key, load(key));
    requestImage(login, "/other", load("/other"), IMAGE_NEAR);
    const grid = requestImage(login, "/shared", load("/shared"), IMAGE_NEAR);
    const bubble = requestImage(login, "/shared", load("/shared"), IMAGE_VISIBLE);
    await settle();
    expect(started.at(-1)).toBe("/shared");
    expect(started.filter((key) => key === "/shared")).toHaveLength(1);
    expect(grid.promise).toBe(bubble.promise);
  });

  test("stops a download nobody wants any more, and starts the next one in its place", async () => {
    const { started, pending, load } = server();
    const keys = Array.from({ length: MAX_PARALLEL_DOWNLOADS + 1 }, (_, i) => `/${i}`);
    const requests = keys.map((key) => requestImage(login, key, load(key)));
    await settle();
    const failure = requests[0].promise.catch((error: unknown) => error);

    requests[0].release();
    await settle();

    expect(pending.get("/0")!.signal.aborted).toBe(true);
    expect(await failure).toMatchObject({ name: "AbortError" });
    expect(started).toEqual(keys);
  });

  test("keeps a download going while one of the places that want it is left", async () => {
    const { pending, load } = server();
    const one = requestImage(login, "/a", load("/a"));
    requestImage(login, "/a", load("/a"));
    await settle();
    one.release();
    await settle();
    expect(pending.get("/a")!.signal.aborted).toBe(false);
  });

  test("never starts a waiting image nobody wants any more", async () => {
    const { started, load, answer } = server();
    const busy = Array.from({ length: MAX_PARALLEL_DOWNLOADS }, (_, i) => `/busy-${i}`);
    for (const key of busy) requestImage(login, key, load(key));
    const gone = requestImage(login, "/gone", load("/gone"));
    requestImage(login, "/next", load("/next"));
    await settle();
    gone.release();
    await answer("/busy-0");
    expect(started).toEqual([...busy, "/next"]);
    expect(peekImage(login, "/gone")).toBeUndefined();
  });

  test("does not stop a download let go of and wanted again at once (a remount)", async () => {
    const { started, pending, load } = server();
    const first = requestImage(login, "/a", load("/a"));
    await settle();
    first.release();
    requestImage(login, "/a", load("/a"));
    await settle();
    expect(started).toEqual(["/a"]);
    expect(pending.get("/a")!.signal.aborted).toBe(false);
  });

  test("starts a stopped image cleanly when it is wanted again, whatever the stopped download does later", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const { started, pending, load } = server();
    const stopped = requestImage(login, "/a", load("/a"));
    stopped.promise.catch(() => {});
    await settle();
    const late = pending.get("/a")!;
    stopped.release();
    await settle();

    const again = requestImage(login, "/a", load("/a"));
    await settle();
    expect(started).toEqual(["/a", "/a"]);
    const fresh = pending.get("/a")!;
    expect(fresh).not.toBe(late);

    // The stopped download answers after all (its server ignored the abort): nothing of it is kept.
    late.resolve(new Blob(["old"]));
    await settle();
    expect(peekImage(login, "/a")).toBeUndefined();

    fresh.resolve(new Blob(["new"]));
    const url = await again.promise;
    expect(peekImage(login, "/a")).toBe(url);
    expect(await (await fetch(url)).text()).toBe("new");
    expect(revoke).not.toHaveBeenCalled();
  });

  test("letting go of a failed request leaves the image's next download alone", async () => {
    const { pending, load, answer, fail } = server();
    const failed = requestImage(login, "/a", load("/a"));
    failed.promise.catch(() => {});
    await settle();
    await fail("/a");
    const next = requestImage(login, "/a", load("/a"));
    await settle();
    failed.release();
    await settle();
    expect(pending.get("/a")!.signal.aborted).toBe(false);
    await answer("/a");
    expect(peekImage(login, "/a")).toBe(await next.promise);
  });

  test("stops everything when another account signs in", async () => {
    const { pending, load } = server();
    requestImage(login, "/a", load("/a")).promise.catch(() => {});
    await settle();
    requestImage({}, "/b", load("/b"));
    await settle();
    expect(pending.get("/a")!.signal.aborted).toBe(true);
    expect(pending.get("/b")!.signal.aborted).toBe(false);
  });
});
