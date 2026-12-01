/**
 * The images of the conversations downloaded in this page, as object URLs: a picture seen in a bubble is not downloaded
 * again for the shared-media grid, the preview, or when its message scrolls back into view. An image in use (by a
 * mounted <img>) is never let go; of those nobody uses, the most recently used are kept, within a count and a weight.
 *
 * Downloads go through a queue: only a few at once, what is on the screen before what is only near it, each rank in the
 * order its images got there. A download nobody wants any more before it is done (its message scrolled far away or
 * left the page) is stopped, or never started; the next request for that image starts afresh.
 */

/** How urgently an image is wanted: the higher, the sooner it is downloaded. */
export type ImagePriority = number;
/** Within the margin around the screen, not on it yet. */
export const IMAGE_NEAR: ImagePriority = 1;
/** On the screen. */
export const IMAGE_VISIBLE: ImagePriority = 2;
/** Opened by the reader (shown large in the preview): ahead of everything else waiting. */
export const IMAGE_OPENED: ImagePriority = 3;

/** How many images are downloaded at the same time; the others wait their turn. */
export const MAX_PARALLEL_DOWNLOADS = 4;
/** How many images nobody shows any more stay in memory (thumbnails are ~30–60 KB each)… */
export const MAX_IDLE_IMAGES = 200;
/** …and how much they may weigh together (a few opened originals are enough to reach it). */
export const MAX_IDLE_BYTES = 48 * 1024 * 1024;

/** One place that wants an image, at its own priority. */
type Claim = { priority: ImagePriority; anonymous: boolean };

type Download = {
  load: (signal: AbortSignal) => Promise<Blob>;
  controller: AbortController;
  priority: ImagePriority;
  /** When it got its present priority: earlier goes first among equals. */
  since: number;
  running: boolean;
  resolve: (url: string) => void;
  reject: (reason: unknown) => void;
};

type Entry = {
  key: string;
  promise: Promise<string>;
  url?: string;
  bytes: number;
  claims: Set<Claim>;
  /** While it is waiting or being downloaded. */
  download?: Download;
};

/** What `requestImage` hands back: the image's object URL to come, and the means to re-rank or let go of it. */
export type ImageRequest = {
  promise: Promise<string>;
  /** Re-ranks the download while it has not started or finished (a no-op afterwards). */
  setPriority(priority: ImagePriority): void;
  /** Stops using the image; idempotent. */
  release(): void;
};

let owner: object | null = null;
// In order of last use, the least recent first.
const entries = new Map<string, Entry>();
const waiting = new Set<Entry>();
let running = 0;
let clock = 0;
let pumpScheduled = false;

const abortError = () => new DOMException("Nobody wants this image any more", "AbortError");

/** Drops everything, e.g. when another account signs in on the page; downloads under way are stopped. */
export function clearImageCache(): void {
  for (const entry of entries.values()) {
    if (entry.url) URL.revokeObjectURL(entry.url);
    if (entry.download) stop(entry);
  }
  entries.clear();
  waiting.clear();
  running = 0;
}

/** The object URL of an image downloaded already, without waiting. */
export function peekImage(login: object, key: string): string | undefined {
  return owner === login ? entries.get(key)?.url : undefined;
}

/**
 * Starts using an image: queues its download with `load` (which should give up when its signal aborts) unless it is
 * there or on its way already, in which case its priority is raised if this one is higher. Every request needs its
 * `release` once the image is no longer shown or wanted. A failed or stopped download is forgotten, so a later request
 * tries again.
 */
export function requestImage(
  login: object,
  key: string,
  load: (signal: AbortSignal) => Promise<Blob>,
  priority: ImagePriority = IMAGE_VISIBLE,
): ImageRequest {
  return claimImage(login, key, load, priority, false);
}

/** `requestImage` without a handle: let go of with `releaseImage`. */
export function acquireImage(
  login: object,
  key: string,
  load: (signal: AbortSignal) => Promise<Blob>,
  priority: ImagePriority = IMAGE_VISIBLE,
): Promise<string> {
  return claimImage(login, key, load, priority, true).promise;
}

/** Ends one use started by `acquireImage`. */
export function releaseImage(login: object, key: string): void {
  if (owner !== login) return;
  const entry = entries.get(key);
  if (!entry) return;
  for (const claim of entry.claims) {
    if (!claim.anonymous) continue;
    entry.claims.delete(claim);
    letGo(entry);
    return;
  }
}

function claimImage(
  login: object,
  key: string,
  load: (signal: AbortSignal) => Promise<Blob>,
  priority: ImagePriority,
  anonymous: boolean,
): ImageRequest {
  if (owner !== login) {
    clearImageCache();
    owner = login;
  }
  const entry = entries.get(key) ?? create(key, load);
  // Most recently used last.
  entries.delete(key);
  entries.set(key, entry);

  const claim: Claim = { priority, anonymous };
  entry.claims.add(claim);
  rank(entry);

  return {
    promise: entry.promise,
    setPriority(next) {
      if (claim.priority === next || !entry.claims.has(claim)) return;
      claim.priority = next;
      rank(entry);
    },
    release() {
      if (entry.claims.delete(claim)) letGo(entry);
    },
  };
}

function create(key: string, load: (signal: AbortSignal) => Promise<Blob>): Entry {
  let resolve!: (url: string) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<string>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  // Nobody may be listening by the time it fails or is stopped.
  promise.catch(() => {});
  const entry: Entry = { key, promise, bytes: 0, claims: new Set() };
  entry.download = { load, controller: new AbortController(), priority: 0, since: 0, running: false, resolve, reject };
  waiting.add(entry);
  schedulePump();
  return entry;
}

/** Gives a download the highest priority of those who want it; a change puts it behind the others of its new rank. */
function rank(entry: Entry): void {
  const download = entry.download;
  if (!download || download.running) return;
  let priority = -Infinity;
  for (const claim of entry.claims) priority = Math.max(priority, claim.priority);
  if (priority === download.priority) return;
  download.priority = priority;
  download.since = ++clock;
  schedulePump();
}

/** After a use ended: an image nobody wants is stopped if not there yet, or else kept idle within the limits. */
function letGo(entry: Entry): void {
  const { key } = entry;
  // Failed, stopped or cleared already: a later entry for the same image is none of its business.
  if (entries.get(key) !== entry) return;
  if (entry.claims.size > 0) {
    rank(entry);
    return;
  }
  if (entry.download) {
    // Not at once: a component that remounts (or moves) lets go and asks again in the same task.
    queueMicrotask(() => {
      if (entry.claims.size > 0 || !entry.download || entries.get(key) !== entry) return;
      entries.delete(key);
      stop(entry);
      schedulePump();
    });
    return;
  }
  // Most recently used last.
  entries.delete(key);
  entries.set(key, entry);
  trim();
}

/** Aborts (or unqueues) a download and rejects its promise. */
function stop(entry: Entry): void {
  const download = entry.download!;
  entry.download = undefined;
  waiting.delete(entry);
  if (download.running) running--;
  download.controller.abort(abortError());
  download.reject(abortError());
}

function schedulePump(): void {
  if (pumpScheduled) return;
  pumpScheduled = true;
  // Once the requests of the current task are all in, so they are ranked together.
  queueMicrotask(() => {
    pumpScheduled = false;
    pump();
  });
}

function pump(): void {
  while (running < MAX_PARALLEL_DOWNLOADS && waiting.size > 0) {
    let next: Entry | undefined;
    for (const entry of waiting) {
      const a = entry.download!;
      const b = next?.download;
      if (!b || a.priority > b.priority || (a.priority === b.priority && a.since < b.since)) next = entry;
    }
    start(next!);
  }
}

function start(entry: Entry): void {
  const download = entry.download!;
  waiting.delete(entry);
  download.running = true;
  running++;
  const current = () => entry.download === download;
  new Promise<Blob>((resolve) => resolve(download.load(download.controller.signal))).then(
    (blob) => {
      // Stopped meanwhile (nobody wanted it, or the cache was cleared): nothing of it is kept.
      if (!current()) return;
      entry.download = undefined;
      running--;
      entry.url = URL.createObjectURL(blob);
      entry.bytes = blob.size;
      download.resolve(entry.url);
      schedulePump();
    },
    (failure: unknown) => {
      if (!current()) return;
      entry.download = undefined;
      running--;
      if (entries.get(entry.key) === entry) entries.delete(entry.key);
      download.reject(failure);
      schedulePump();
    },
  );
}

/** Lets go of the least recently used images nobody shows, beyond `MAX_IDLE_IMAGES` or `MAX_IDLE_BYTES`. */
function trim(): void {
  let count = 0;
  let bytes = 0;
  for (const entry of entries.values()) {
    if (entry.claims.size > 0 || !entry.url) continue;
    count++;
    bytes += entry.bytes;
  }
  for (const [key, entry] of entries) {
    if (count <= MAX_IDLE_IMAGES && bytes <= MAX_IDLE_BYTES) break;
    if (entry.claims.size > 0 || !entry.url) continue;
    URL.revokeObjectURL(entry.url);
    entries.delete(key);
    count--;
    bytes -= entry.bytes;
  }
}
