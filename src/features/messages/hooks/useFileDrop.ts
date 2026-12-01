"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

/** Without a `dragover` for this long the drag is taken to have gone (left the window, been cancelled). */
const DRAG_WATCHDOG_MS = 500;

/** Whether what is dragged has files in it (not selected text, a link or an image from the page). */
const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");

/**
 * Files dragged from outside onto an element (a thread): `over` while they are above it, `onFiles` with them when they
 * are dropped. `dragenter` and `dragleave` come for every child the pointer crosses, so they are counted; and as a
 * drag that leaves the window, or is cancelled with Escape, may not send the last `dragleave`, `over` also ends when no
 * `dragover` has come for a moment. Drags of anything but files are left alone.
 *
 * While `enabled` is false (editing a message, nobody to write to) nothing is shown or taken, but a file dropped on the
 * element is still kept from the browser, which would otherwise open it in place of the page.
 */
export function useFileDrop(enabled: boolean, onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const watchdog = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const end = useCallback(() => {
    depth.current = 0;
    clearTimeout(watchdog.current);
    setOver(false);
  }, []);
  const renew = useCallback(() => {
    clearTimeout(watchdog.current);
    watchdog.current = setTimeout(end, DRAG_WATCHDOG_MS);
  }, [end]);
  useEffect(() => () => clearTimeout(watchdog.current), []);

  const handlers = {
    onDragEnter: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth.current += 1;
      setOver(true);
      renew();
    },
    onDragOver: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = enabled ? "copy" : "none";
      setOver(true);
      renew();
    },
    onDragLeave: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) end();
    },
    onDrop: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      end();
      const files = Array.from(event.dataTransfer.files);
      if (enabled && files.length > 0) onFiles(files);
    },
  };

  return { over: over && enabled, handlers };
}
