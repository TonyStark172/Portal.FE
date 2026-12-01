"use client";

import { useState, type ReactNode } from "react";
import { Popover } from "@heroui/react";
import { useLocale } from "@/shared/i18n";
import { ReactionGrid, ReactionStrip } from "./MessageMenu";

/**
 * What the 🙂 beside a message opens: Telegram's reaction strip (the reader's top reactions, the eighth peeking, and a
 * round button that turns it into the full emoji choice). The reader's own reaction is marked; picking it again
 * removes it.
 */
export function ReactionPopover({ trigger, myReaction, only = null, onPick, onOpenChange, placement }: {
  trigger: ReactNode;
  myReaction: string | null;
  /** Once the message carries the most kinds of emoji, the only ones left (see ReactionStrip). */
  only?: string[] | null;
  /** The emoji picked (null: the reader picked their own again) and where, for its flight to the message. */
  onPick: (emoji: string | null, source: Element | null) => void;
  onOpenChange?: (open: boolean) => void;
  placement: "top start" | "top end";
}) {
  const { t } = useLocale();
  const [isOpen, setOpen] = useState(false);
  const [full, setFull] = useState(false);

  // Back to the strip when it opens again (not as it closes, which would swap the content mid-animation).
  const open = (next: boolean) => {
    setOpen(next);
    if (next) setFull(false);
    onOpenChange?.(next);
  };
  const pick = (emoji: string | null, source: Element | null) => {
    onPick(emoji, source);
    open(false);
  };

  return (
    <Popover isOpen={isOpen} onOpenChange={open}>
      {trigger}
      <Popover.Content placement={placement} className={full ? undefined : "rounded-full"}>
        {full ? (
          <Popover.Dialog aria-label={t("messages.moreReactions")} className="max-h-[inherit] p-0">
            <ReactionGrid myReaction={myReaction} onPick={pick} />
          </Popover.Dialog>
        ) : (
          <Popover.Dialog aria-label={t("messages.action.react")} className="rounded-full p-0">
            <ReactionStrip myReaction={myReaction} only={only} onPick={pick} onExpand={() => setFull(true)} />
          </Popover.Dialog>
        )}
      </Popover.Content>
    </Popover>
  );
}
