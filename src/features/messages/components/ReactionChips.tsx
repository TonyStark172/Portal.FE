"use client";

import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { Tooltip } from "@heroui/react";
import type { ChatReactionDto, ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { useLongPress } from "../hooks/useLongPress";
import { prefersReducedMotion } from "../lib/mediaViewer";
import { memberName } from "../lib/messageText";
import { launchReactionFlight } from "../lib/reactionFlight";
import { chipOrder, NAMED, showsFaces } from "../lib/reactions";

/**
 * Where the chips are drawn, which decides their colours: inside the reader's own (accent) bubble, inside someone
 * else's, or outside any bubble on the conversation's background (images, large emoji, polls).
 */
export type ReactionChipsPlace = "mine" | "theirs" | "outside";

/** The reader's own emoji is filled; on their accent bubble it is the inverse, so it still stands out. */
const CHIP_COLORS: Record<ReactionChipsPlace, { fill: string; chosen: string; other: string; ring: string }> = {
  mine: {
    fill: "bg-accent-foreground",
    chosen: "text-accent",
    other: "bg-accent-foreground/20 text-accent-foreground hover:bg-accent-foreground/30",
    ring: "ring-accent-foreground",
  },
  theirs: {
    fill: "bg-accent",
    chosen: "text-accent-foreground",
    other: "bg-accent/12 text-accent hover:bg-accent/20",
    ring: "ring-accent",
  },
  outside: {
    fill: "bg-accent",
    chosen: "text-accent-foreground",
    other: "bg-accent/12 text-accent hover:bg-accent/20",
    ring: "ring-accent",
  },
};

export type ReactionChipsProps = {
  /** The message they are on: a reaction the reader chose for it flies to its chip (see reactionFlight). */
  messageId: number;
  reactions: ChatReactionDto[];
  members: ConversationMemberDto[];
  myId: number | undefined;
  /** The reader as a member (name and avatar), for their own face on a chip; the others are among `members`. */
  me: ConversationMemberDto | undefined;
  place: ReactionChipsPlace;
  /** Each chip grows and settles once (reactions new to the reader, just seen). */
  pop?: boolean;
  /** No reacting (a message the server does not have yet). */
  disabled?: boolean;
  /** Reacting is closed (a dissolved group): pressing a chip does nothing, but who chose it is still named and listed. */
  readOnly?: boolean;
  /**
   * The reader may not react (the group does not let its members): pressing the chip of their own reaction still takes
   * it back, the others' chips do nothing but name and list who chose them.
   */
  onlyTakeBack?: boolean;
  /** Reacts with the emoji, or takes the reader's back when it is theirs already. */
  onToggle: (emoji: string) => void;
  /** Lists who chose the emoji, in a menu by its chip (`chip`): a right click, or a long touch. */
  onMenu: (emoji: string, chip: HTMLElement) => void;
  /** Drawn after the chips, on their line when it fits, else on its own at the end: the message's time. */
  children?: ReactNode;
  className?: string;
};

const chipSelector = (emoji: string) => `[data-reaction="${CSS.escape(emoji)}"]`;

/**
 * A message's reactions as Telegram draws them: one rounded chip per emoji, the most chosen first, with the faces of
 * who chose it while fewer than four people reacted in all, else how many chose it. The reader's own emoji is filled.
 * Pressing a chip reacts with it, or takes the reader's reaction back when it is that one; who reacted is named in its
 * tooltip, and listed by a right click or a long touch.
 */
export function ReactionChips(props: ReactionChipsProps) {
  const { messageId, reactions, members, myId, me, place, pop, disabled, readOnly, onlyTakeBack, onToggle, onMenu, children, className = "" } = props;
  const { t } = useLocale();
  const colors = CHIP_COLORS[place];
  const box = useRef<HTMLDivElement>(null);
  const ordered = chipOrder(reactions);
  const faces = showsFaces(reactions);
  const mine = myId === undefined ? undefined : reactions.find((reaction) => reaction.userIds.includes(myId))?.emoji;

  // The reader's reaction as it changes: a picture of it flies in from where it was chosen, else its fill grows in.
  const before = useRef<{ mine: string | undefined; emojis: Set<string> } | null>(null);
  const emojis = ordered.map((reaction) => reaction.emoji).join(" ");
  useLayoutEffect(() => {
    const previous = before.current;
    before.current = { mine, emojis: new Set(emojis.split(" ")) };
    if (!mine || previous?.mine === mine) return;
    const chip = box.current?.querySelector<HTMLElement>(chipSelector(mine));
    const target = chip?.querySelector<HTMLElement>("[data-reaction-emoji]");
    if (!chip || !target) return;
    const fill = chip.querySelector<HTMLElement>("[data-reaction-fill]");
    const flew = launchReactionFlight(messageId, mine, { chip, target, fill, isNew: !previous?.emojis.has(mine) });
    // Chosen by its chip (or with no picture to fly): just the fill; not as the chips are first drawn.
    if (!flew && previous && fill && !prefersReducedMotion()) {
      fill.classList.remove("reaction-fill-in");
      void fill.offsetWidth;
      fill.classList.add("reaction-fill-in");
    }
  }, [mine, emojis, messageId]);

  // A long touch lists who chose the emoji: the click that ends it is not a reaction.
  const longPress = useLongPress(({ target }) => {
    const chip = target.closest<HTMLElement>("[data-reaction]");
    if (chip) onMenu(chip.dataset.reaction!, chip);
  });
  /** Whether pressing the chip of `emoji` does anything: reacting with it, or taking the reader's own back. */
  const pressable = (emoji: string) => !disabled && !readOnly && (!onlyTakeBack || emoji === mine);
  const onClick = (event: MouseEvent, emoji: string) => {
    // Inside a bubble, whose own double click answers the message.
    event.stopPropagation();
    if (pressable(emoji)) onToggle(emoji);
  };
  const onContextMenu = (event: MouseEvent<HTMLElement>, emoji: string) => {
    event.preventDefault();
    event.stopPropagation();
    if (longPress.handled()) return;
    if (!disabled) onMenu(emoji, event.currentTarget);
  };

  const person = (userId: number): ConversationMemberDto | undefined =>
    userId === myId ? me : members.find((member) => member.userId === userId);

  return (
    <div ref={box} className={`flex flex-wrap items-center gap-1 ${className}`} data-testid="reactions" {...longPress.handlers}>
      {ordered.map((reaction) => {
        const chosen = reaction.emoji === mine;
        const count = reaction.userIds.length;
        // At most NAMED names, then how many more: a chip many chose still fits its tooltip.
        const named = reaction.userIds.slice(0, NAMED).map((id) => memberName(id, members, myId, t)).join(", ");
        const names = count > NAMED ? t("messages.andOthers").replace("{names}", named).replace("{n}", String(count - NAMED)) : named;
        const chip = (
          <button
            type="button"
            data-reaction={reaction.emoji}
            data-action={`reaction:${reaction.emoji}`}
            aria-label={`${reaction.emoji} ${count} — ${names}`}
            aria-pressed={chosen}
            aria-disabled={!pressable(reaction.emoji) || undefined}
            onClick={(event) => onClick(event, reaction.emoji)}
            onContextMenu={(event) => onContextMenu(event, reaction.emoji)}
            onDoubleClick={(event) => event.stopPropagation()}
            className={`reaction-chip relative isolate flex h-7 items-center gap-1 rounded-full ps-1.5 pe-1 text-[0.8125rem] font-semibold leading-none outline-none transition-colors select-none focus-visible:ring-2 focus-visible:ring-focus ${
              chosen ? colors.chosen : colors.other
            } ${pop ? "reaction-pop" : ""} ${faces ? "" : "pe-2.5"}`}
          >
            {chosen && <span aria-hidden data-reaction-fill className={`absolute inset-0 -z-10 rounded-full ${colors.fill}`} />}
            <span aria-hidden data-reaction-emoji className="text-lg leading-none">{reaction.emoji}</span>
            {faces ? (
              <span aria-hidden className="flex items-center">
                {reaction.userIds.map((id, index) => {
                  const who = person(id);
                  return (
                    <UserAvatar
                      key={id}
                      fullName={who?.fullName}
                      avatarUrl={who?.avatarUrl}
                      size="sm"
                      className={`size-5 text-[0.5625rem] ${index > 0 ? "-ms-1.5" : ""} ${chosen ? `ring-2 ${colors.ring}` : ""}`}
                    />
                  );
                })}
              </span>
            ) : (
              <span aria-hidden>{count}</span>
            )}
          </button>
        );
        return (
          <Tooltip key={reaction.emoji} delay={400}>
            {chip}
            <Tooltip.Content className="max-w-64 text-start">{`${reaction.emoji} ${names}`}</Tooltip.Content>
          </Tooltip>
        );
      })}
      {children}
    </div>
  );
}
