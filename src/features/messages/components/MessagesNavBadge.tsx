"use client";

import { useGetUnreadConversationCountQuery } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { useLogin } from "@/shared/session/login";
import { formatUnreadConversations } from "../api";
import { UnreadBadge } from "./UnreadBadge";

/**
 * How many conversations have unread messages, beside "Messages" in the menu (a dot on the collapsed rail): not the
 * muted ones, unless some of their unread messages mention the reader (as Telegram counts them; see countsAsUnread,
 * which the thread's optimistic updates of this count follow). Kept current by the hub's "Messages" signal, which
 * reads every conversation query again.
 */
export function MessagesNavBadge() {
  const { t } = useLocale();
  const login = useLogin();
  const { currentData: count = 0 } = useGetUnreadConversationCountQuery(undefined, { skip: login === null });
  const label = formatUnreadConversations(count);
  if (label === null) return null;

  return (
    <UnreadBadge
      label={label}
      srLabel={t("messages.unreadConversations")}
      className="ms-auto group-data-[state=collapsed]/sidebar:absolute group-data-[state=collapsed]/sidebar:end-0.5 group-data-[state=collapsed]/sidebar:top-0.5 group-data-[state=collapsed]/sidebar:size-2 group-data-[state=collapsed]/sidebar:min-w-0 group-data-[state=collapsed]/sidebar:p-0"
      contentClassName="group-data-[state=collapsed]/sidebar:sr-only"
    />
  );
}
