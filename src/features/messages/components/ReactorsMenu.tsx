"use client";

import { useState, type RefObject } from "react";
import { Dialog } from "react-aria-components/Dialog";
import { Popover } from "react-aria-components/Popover";
import { Label, Menu, Skeleton } from "@heroui/react";
import { Heart } from "@gravity-ui/icons";
import { useGetChatMessageReactionsQuery, type ChatMessageDto } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { relativeTime } from "../lib/messageTime";
import type { ReactionsTab } from "./MessageMenu";

/** How many of who chose an emoji the menu by its chip names; the rest are in the full list. */
const SHOWN = 6;

/** A chip's menu: the message, the emoji, and the chip it opens by. */
export type ChipMenuTarget = { messageId: number; emoji: string; chip: HTMLElement };

/**
 * What a right click or a long touch on a reaction's chip opens, as Telegram's: a small menu over the chip naming the
 * latest who chose that emoji (with how long ago), and the way to the full list on that emoji's tab.
 */
export function ReactorsMenu({ target, message, onShowReactions, onClose }: {
  target: ChipMenuTarget | null;
  message: ChatMessageDto | null;
  onShowReactions: (message: ChatMessageDto, tab?: ReactionsTab) => void;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const isOpen = target !== null && message !== null && message.reactions.some((reaction) => reaction.emoji === target.emoji);
  // What it was opened for stays drawn while it closes.
  const [shown, setShown] = useState<{ target: ChipMenuTarget; message: ChatMessageDto } | null>(null);
  if (isOpen && (shown?.target !== target || shown.message !== message)) setShown({ target, message });
  const messageId = shown?.message.id ?? 0;
  const { currentData: reactors } = useGetChatMessageReactionsQuery({ messageId }, { skip: !isOpen });
  if (!shown) return null;

  const count = shown.message.reactions.find((reaction) => reaction.emoji === shown.target.emoji)?.userIds.length ?? 0;
  const people = (reactors ?? [])
    .filter((reactor) => reactor.emoji === shown.target.emoji)
    .sort((a, b) => b.reactedAt.localeCompare(a.reactedAt))
    .slice(0, SHOWN);

  return (
    <Popover
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      triggerRef={{ current: shown.target.chip } as RefObject<Element | null>}
      placement="top start"
      offset={6}
      containerPadding={8}
      className="message-menu dropdown__popover w-64 outline-none"
    >
      <Dialog aria-label={`${shown.target.emoji} ${count}`} className="outline-none" data-testid="reactors-menu">
        {reactors ? (
          <ul className="flex flex-col p-1.5 pb-0">
            {people.map((person) => (
              <li key={person.userId} className="flex items-center gap-2.5 px-2 py-1.5">
                <UserAvatar fullName={person.fullName} avatarUrl={person.avatarUrl} size="sm" className="size-7 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-foreground">{person.fullName}</span>
                  <span className="block text-xs text-muted">
                    {relativeTime(person.reactedAt, locale, { justNow: t("messages.justNow") })}
                  </span>
                </span>
                <span aria-hidden className="text-base leading-none">{person.emoji}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div role="status" aria-label={t("common.loading")} className="flex flex-col p-1.5 pb-0">
            {Array.from({ length: Math.min(count, SHOWN) }, (_, i) => (
              <div key={i} className="flex items-center gap-2.5 px-2 py-1.5">
                <Skeleton className="size-7 shrink-0 rounded-full" />
                <Skeleton className="h-3.5 w-32 rounded-full" />
              </div>
            ))}
          </div>
        )}
        <Menu
          aria-label={`${shown.target.emoji} ${count}`}
          autoFocus="first"
          className="p-1.5"
          onAction={() => {
            onClose();
            onShowReactions(shown.message, shown.target.emoji);
          }}
        >
          <Menu.Item id="all" textValue={t("messages.viewAllReactions")}>
            <Heart className="size-4" />
            <Label>{t("messages.viewAllReactions")}</Label>
          </Menu.Item>
        </Menu>
      </Dialog>
    </Popover>
  );
}
