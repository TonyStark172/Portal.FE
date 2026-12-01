"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button as AriaButton } from "react-aria-components";
import { Button, Popover, toast } from "@heroui/react";
import { Comment } from "@gravity-ui/icons";
import {
  useStartDirectConversationMutation,
  type ChatMentionDto,
  type ConversationMemberDto,
} from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { MENTION_CLASS, MENTION_OF_ME_CLASS } from "../lib/messageText";

/**
 * A mention in a message. A colleague's opens a small card of them (the portal has no profile page of another person
 * yet) with a button that opens the direct conversation with them; "@all" and a mention of the reader are only marked
 * (one in someone else's message stands out, as on Telegram).
 */
export function MessageMention({ mention, name, member, myId, highlight, children }: {
  mention: ChatMentionDto;
  /** The name as the message writes it (without "@"), for one who has left the group since. */
  name: string;
  /** The member it mentions, when they are still in the group. */
  member: ConversationMemberDto | undefined;
  myId: number | undefined;
  /** It mentions the reader (or everyone) in someone else's message. */
  highlight: boolean;
  /** Its text as drawn (with any search marks). */
  children: ReactNode;
}) {
  const className = `${MENTION_CLASS} ${highlight ? MENTION_OF_ME_CLASS : ""}`;
  const userId = mention.userId;
  if (userId === null || userId === myId) {
    return <span data-mention={userId ?? "all"} className={className}>{children}</span>;
  }
  return (
    <Popover>
      <AriaButton
        data-mention={userId}
        className={`${className} inline cursor-pointer rounded-[4px] text-start outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus`}
      >
        {children}
      </AriaButton>
      <Popover.Content placement="top">
        <MentionCard userId={userId} name={name} member={member} />
      </Popover.Content>
    </Popover>
  );
}

/** Who a mention is of: their face, name and role in the group, and a way to write to them alone. */
function MentionCard({ userId, name: written, member }: { userId: number; name: string; member: ConversationMemberDto | undefined }) {
  const { t } = useLocale();
  const router = useRouter();
  const [start, { isLoading }] = useStartDirectConversationMutation();
  const name = member?.fullName ?? written;
  const role = member?.role === "Leader" ? t("messages.role.leader") : member?.role === "Deputy" ? t("messages.role.deputy") : null;

  async function openDirect() {
    try {
      const conversation = await start({ startDirectConversationCommand: { userId } }).unwrap();
      router.replace(`/messages?c=${conversation.id}`, { scroll: false });
    } catch (failure) {
      toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
    }
  }

  return (
    <Popover.Dialog aria-label={name} className="flex w-64 flex-col gap-3 p-3">
      <div className="flex items-center gap-3">
        <UserAvatar fullName={name} avatarUrl={member?.avatarUrl} size="md" className="shrink-0" />
        <div className="min-w-0">
          <p className="truncate font-medium">{name}</p>
          {member && !member.isActive ? (
            <p className="truncate text-xs text-muted">{t("messages.inactiveAccount")}</p>
          ) : role ? (
            <p className="truncate text-xs text-muted">{role}</p>
          ) : null}
        </div>
      </div>
      {(!member || member.isActive) && (
        <Button size="sm" variant="secondary" className="w-full" isPending={isLoading} onPress={() => void openDirect()}>
          <Comment className="size-4" />
          {t("messages.mention.sendMessage")}
        </Button>
      )}
    </Popover.Dialog>
  );
}
