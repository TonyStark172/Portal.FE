import { At, HeartFill } from "@gravity-ui/icons";

type Props = {
  /** What it shows: "1" to "99", or "99+" (formatUnreadConversations). */
  label: string;
  /** Read before the number by a screen reader ("Chưa đọc: 3"). */
  srLabel: string;
  /** Grey instead of the accent, for a muted conversation. */
  muted?: boolean;
  /** "lg": 24px high, bold, on the thread's corner buttons (as Telegram's). */
  size?: "sm" | "lg";
  className?: string;
  contentClassName?: string;
};

/**
 * How many unread, beside "Messages" in the menu and on a conversation in the list: a 16px circle for one digit, a
 * pill for more. Inter's "1" has its flag on the left and its stem on the right, so its ink sits about 0.044em right
 * of its box; it is drawn that much to the left so it reads as centred, like the other digits. The large one (on the
 * thread's corner buttons) is 24px high, its muted grey solid enough to read on the button's surface.
 */
export function UnreadBadge({ label, srLabel, muted, size = "sm", className = "", contentClassName = "" }: Props) {
  const shape = size === "lg"
    ? `h-6 min-w-6 px-1.5 text-sm font-bold ${muted ? "bg-muted text-background" : "bg-accent text-accent-foreground"}`
    : `h-4 min-w-4 px-1 text-[0.6875rem] font-semibold ${muted ? "bg-default text-muted" : "bg-accent text-accent-foreground"}`;
  return (
    <span
      data-muted={muted || undefined}
      className={`inline-flex shrink-0 items-center justify-center rounded-full leading-none ${shape} ${className}`}
    >
      <span className={contentClassName}>
        <span className="sr-only">{srLabel}: </span>
        <span className={label === "1" ? "relative -left-[0.044em]" : undefined}>{label}</span>
      </span>
    </span>
  );
}

/**
 * A heart in a circle the size of UnreadBadge, beside it on a conversation in the list, while others' reactions to the
 * reader's messages there are new to them: Telegram's reaction badge.
 */
export function ReactionBadge({ srLabel, className = "" }: { srLabel: string; className?: string }) {
  return (
    <span
      role="img"
      aria-label={srLabel}
      title={srLabel}
      data-testid="reaction-badge"
      className={`inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-danger text-danger-foreground ${className}`}
    >
      <HeartFill aria-hidden className="size-2.5" />
    </span>
  );
}

/**
 * An @ in an accent circle the size of UnreadBadge, before it on a conversation in the list, while messages there that
 * mention the reader are not seen yet: Telegram's mention badge, in the accent even when the conversation is muted.
 */
export function MentionBadge({ srLabel, className = "" }: { srLabel: string; className?: string }) {
  return (
    <span
      role="img"
      aria-label={srLabel}
      title={srLabel}
      data-testid="mention-badge"
      className={`inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground ${className}`}
    >
      <At aria-hidden className="size-3" />
    </span>
  );
}
