"use client";

import { useState, type ReactNode } from "react";
import { Tab, TabList, TabPanel, Tabs } from "react-aria-components/Tabs";
import { Alert, Button, Modal, Skeleton } from "@heroui/react";
import { CheckDouble, Heart } from "@gravity-ui/icons";
import {
  useGetChatMessageReactionsQuery,
  type ChatMessageDto,
  type ChatReactorDto,
  type ConversationMemberDto,
} from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { whenLabel } from "../lib/messageTime";
import { chipOrder, reactionTotal, readersOf } from "../lib/reactions";
import type { ReactionsTab } from "./MessageMenu";

/** A person in the list: who reacted (with their emoji and when), or who has only seen the message. */
type Row = { userId: number; fullName: string; avatarUrl: string | null; emoji: string | null; reactedAt: string | null };

const fromReactor = (reactor: ChatReactorDto): Row => ({ ...reactor });
const fromReader = (member: ConversationMemberDto, reacted?: ChatReactorDto): Row => ({
  userId: member.userId,
  fullName: member.fullName,
  avatarUrl: member.avatarUrl,
  emoji: reacted?.emoji ?? null,
  reactedAt: reacted?.reactedAt ?? null,
});

/** A tab of the list, shaped as a reaction chip: its icon or emoji and how many. */
function ChipTab({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <Tab
      id={id}
      aria-label={label}
      className={({ isSelected }) =>
        `flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-sm font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
          isSelected ? "bg-accent text-accent-foreground" : "bg-accent/12 text-accent hover:bg-accent/20"
        }`
      }
    >
      {children}
    </Tab>
  );
}

/**
 * Who reacted to a message, as Telegram's list: chip-shaped tabs, a group's "seen" first (who has read it), then
 * everyone who reacted, then one per emoji with its count; each row a person with when they reacted (or that they saw
 * it) and their emoji. In "all", those who reacted come first, then who only saw it. The tabs follow the message as it
 * changes; who reacted is read from the server, so it also names people who have left the group.
 */
export function ReactionsDialog({ message, members, isGroup, tab, onClose }: {
  /** The message shown; null closes the list (so does nothing left to show). */
  message: ChatMessageDto | null;
  members: ConversationMemberDto[];
  isGroup: boolean;
  /** The tab it opens on. */
  tab: ReactionsTab;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const [selectedTab, setSelectedTab] = useState<string>(tab);
  const [shownFor, setShownFor] = useState<{ id: number | null; tab: ReactionsTab }>({ id: null, tab });
  if ((message?.id ?? null) !== shownFor.id || tab !== shownFor.tab) {
    setShownFor({ id: message?.id ?? null, tab });
    setSelectedTab(tab);
  }
  const reactions = message ? chipOrder(message.reactions) : [];
  const total = reactionTotal(reactions);
  const readers = message && isGroup ? readersOf(message, members) : [];
  const isOpen = message !== null && (total > 0 || readers.length > 0);
  const { currentData: reactors, isError, refetch } = useGetChatMessageReactionsQuery(
    { messageId: message?.id ?? 0 },
    { skip: !isOpen || total === 0 },
  );
  const tabs = [...(total > 0 ? ["all", ...reactions.map((reaction) => reaction.emoji)] : []), ...(readers.length > 0 ? ["seen"] : [])];
  // How many people "all" lists: who reacted, and who saw it without reacting.
  const everyone = new Set([...reactions.flatMap((reaction) => reaction.userIds), ...readers.map((reader) => reader.userId)]).size;
  // A tab whose emoji nobody uses any more falls back to the first.
  const selected = tabs.includes(selectedTab) ? selectedTab : total > 0 ? "all" : "seen";

  const people = reactors ?? [];
  const rowsOf = (key: string): Row[] => {
    if (key === "seen") {
      // Who reacted among them first, by when they reacted.
      const reacted = new Map(people.map((reactor) => [reactor.userId, reactor]));
      return readers
        .map((reader) => fromReader(reader, reacted.get(reader.userId)))
        .sort((a, b) => (b.reactedAt ?? "").localeCompare(a.reactedAt ?? ""));
    }
    const chosen = people.filter((reactor) => key === "all" || reactor.emoji === key).map(fromReactor);
    if (key !== "all") return chosen;
    const named = new Set(chosen.map((row) => row.userId));
    return [...chosen, ...readers.filter((reader) => !named.has(reader.userId)).map((reader) => fromReader(reader))];
  };
  const waiting = total > 0 && !reactors;

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Container size="sm" placement="center" scroll="inside">
        <Modal.Dialog className="h-[min(30rem,calc(100dvh-2rem))] gap-0 p-0">
          <Modal.CloseTrigger aria-label={t("messages.close")} />
          <Modal.Heading className="sr-only">{t("messages.reactionsTitle")}</Modal.Heading>
          <Tabs selectedKey={selected} onSelectionChange={(key) => setSelectedTab(String(key))} className="flex min-h-0 flex-1 flex-col">
            <TabList aria-label={t("messages.reactionsFilter")} className="flex shrink-0 flex-wrap gap-1.5 border-b border-separator py-3 ps-4 pe-12">
              {total > 0 && (
                // Everyone in its list, by name: who reacted and who only saw it (not the number of reactions).
                <ChipTab key="all" id="all" label={`${t("messages.reactionsAll")}: ${everyone}`}>
                  {t("messages.reactionsAll")} {everyone}
                </ChipTab>
              )}
              {reactions.map((reaction) => (
                <ChipTab key={reaction.emoji} id={reaction.emoji} label={`${reaction.emoji}: ${reaction.userIds.length}`}>
                  <span aria-hidden className="text-base leading-none">{reaction.emoji}</span>
                  {reaction.userIds.length}
                </ChipTab>
              ))}
              {readers.length > 0 && (
                <ChipTab key="seen" id="seen" label={`${t("messages.seen")}: ${readers.length}`}>
                  <CheckDouble aria-hidden className="size-4" />
                  {t("messages.seen")} {readers.length}
                </ChipTab>
              )}
            </TabList>
            {tabs.map((key) => (
              <TabPanel key={key} id={key} className="min-h-0 flex-1 overflow-y-auto scrollbar px-2 py-1 outline-none">
                {isError && total > 0 ? (
                  <Alert status="danger" className="m-2">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Title>{t("messages.reactionsLoadError")}</Alert.Title>
                    </Alert.Content>
                    <Button size="sm" variant="secondary" onPress={() => void refetch()}>
                      {t("common.retry")}
                    </Button>
                  </Alert>
                ) : waiting ? (
                  <div role="status" aria-label={t("common.loading")} className="flex flex-col">
                    {Array.from({ length: Math.min(total, 6) }, (_, i) => (
                      <div key={i} className="flex min-h-15 items-center gap-3 px-2">
                        <Skeleton className="size-10 shrink-0 rounded-full" />
                        <span className="flex flex-col gap-1.5">
                          <Skeleton className="h-3.5 w-40 rounded-full" />
                          <Skeleton className="h-3 w-24 rounded-full" />
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <ul className="flex flex-col">
                    {rowsOf(key).map((row) => (
                      <li key={row.userId} className="flex min-h-15 items-center gap-3 rounded-xl px-2">
                        <UserAvatar fullName={row.fullName} avatarUrl={row.avatarUrl} size="md" className="shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">{row.fullName}</span>
                          <span className="flex items-center gap-1 text-xs text-muted">
                            {row.reactedAt ? (
                              <>
                                <Heart aria-hidden className="size-3 shrink-0" />
                                {whenLabel(row.reactedAt, locale, { today: t("messages.today"), yesterday: t("messages.yesterday") })}
                              </>
                            ) : (
                              <>
                                <CheckDouble aria-hidden className="size-3 shrink-0" />
                                {t("messages.seen")}
                              </>
                            )}
                          </span>
                        </span>
                        {row.emoji && <span aria-label={row.emoji} role="img" className="text-xl leading-none">{row.emoji}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </TabPanel>
            ))}
          </Tabs>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
