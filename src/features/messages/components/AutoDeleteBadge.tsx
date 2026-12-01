"use client";

import { Stopwatch } from "@gravity-ui/icons";
import { useLocale } from "@/shared/i18n";
import { autoDeleteLabel } from "../lib/autoDelete";

const SIZES = {
  sm: "size-4 [&>svg]:size-2.5",
  md: "size-[18px] [&>svg]:size-3",
  lg: "size-6 [&>svg]:size-3.5",
} as const;

/**
 * A timer on the corner of a conversation's picture while its messages are deleted after a while (Telegram's), opposite
 * the green dot; it says how long ("Tự xoá sau 1 tuần"). Nothing when they are not.
 */
export function AutoDeleteBadge({ seconds, size = "md" }: { seconds: number | null | undefined; size?: keyof typeof SIZES }) {
  const { t } = useLocale();
  if (!seconds || seconds <= 0) return null;
  const label = t("messages.autoDelete.badge").replace("{duration}", autoDeleteLabel(seconds, t));
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid="auto-delete-badge"
      className={`absolute -start-0.5 -bottom-0.5 flex items-center justify-center rounded-full border-2 border-background bg-accent text-accent-foreground ${SIZES[size]}`}
    >
      <Stopwatch aria-hidden />
    </span>
  );
}
