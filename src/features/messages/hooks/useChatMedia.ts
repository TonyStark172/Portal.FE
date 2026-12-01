"use client";

import { useCallback } from "react";
import { useAppDispatch } from "@/core/hooks";
import type { ChatAttachmentDto } from "@/shared/api/generated/portalApi";
import { chatAttachmentPath, chatThumbnailPath, messagesApi } from "../api";
import { IMAGE_NEAR, IMAGE_OPENED } from "../lib/imageCache";
import { useChatImage, type VisibilityLevel } from "./useChatImage";

/**
 * Downloads a file under its original name. The API only hands out a short-lived storage address (which says to save the
 * file, under its name); the browser then downloads it straight from the storage with its own progress, never holding
 * the whole file in memory here. Rejects when the address cannot be had (callers tell the user).
 */
export function useDownloadChatAttachment() {
  const dispatch = useAppDispatch();
  return useCallback(
    async (attachment: ChatAttachmentDto) => {
      // A fresh address each time: one kept from earlier could expire while the download starts.
      const { url } = await dispatch(
        messagesApi.endpoints.getChatMediaUrl.initiate(attachment.id, { forceRefetch: true, subscribe: false }),
      ).unwrap();
      // The storage is another origin, where `download` is ignored: the name comes from its Content-Disposition.
      Object.assign(document.createElement("a"), { href: url, download: attachment.fileName, rel: "noopener" }).click();
    },
    [dispatch],
  );
}

/**
 * What a list or a bubble shows of an image: its smaller copy, downloaded once it comes near the screen (`enabled` as
 * `useChatImage` takes it: a `VisibilityLevel` downloads those on the screen first and stops those gone far away). A GIF
 * is shown itself where it should move (`animated`), since its smaller copy is a still.
 */
export function useChatThumbnail(
  attachment: ChatAttachmentDto,
  enabled: boolean | VisibilityLevel,
  animated = false,
): string | undefined {
  const moving = animated && attachment.contentType === "image/gif";
  return useChatImage(moving ? chatAttachmentPath(attachment.id) : chatThumbnailPath(attachment.id), enabled);
}

/** The image itself, for the viewer: downloaded only while it is open, ahead of everything else waiting. */
export function useOpenedChatImage(attachment: ChatAttachmentDto, isOpen: boolean): string | undefined {
  return useChatImage(chatAttachmentPath(attachment.id), isOpen, IMAGE_OPENED);
}

/**
 * Fetches ahead the image the viewer may show next (the one before or after the one open), behind what is on the screen:
 * its smaller copy, so it shows at once, and the image itself. Nothing is kept once it is no longer a neighbour.
 */
export function usePreloadedChatImage(attachment: ChatAttachmentDto | undefined): void {
  useChatImage(attachment ? chatThumbnailPath(attachment.id) : null, true, IMAGE_NEAR);
  useChatImage(attachment ? chatAttachmentPath(attachment.id) : null, true, IMAGE_NEAR);
}
