"use client";

import { useMemo, useState } from "react";
import { Button, Modal, toast } from "@heroui/react";
import { Check } from "@gravity-ui/icons";
import { useForwardChatMessageMutation, useForwardChatMessagesMutation, type ChatMessageDto } from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { pluralKey, useLocale } from "@/shared/i18n";
import { useGetConversationPagesInfiniteQuery } from "../api";
import { canSendContent, groupPermissions } from "../lib/groupRoles";
import { attachmentsLabel, conversationName } from "../lib/messageText";
import { ConversationAvatar } from "./ConversationAvatar";
import { PeoplePicker, PickedChips, togglePerson, type PickedPerson } from "./PeoplePicker";

/** The same limit as Portal.BE's ConversationRules.MaxForwardTargets. */
const MAX_TARGETS = 20;

/**
 * Forwards a message — or several selected together (`messages`, sent in one request, the oldest first) — to recent
 * conversations and to colleagues, picked together, then sent in one go. Groups where the reader may not send every one
 * of them as it is (dissolved, or whose members may not send its text, a web address in it, or a file of its kinds, see
 * canSendContent) are not offered: the server would refuse it there.
 */
export function ForwardDialog({ message = null, messages = null, onClose, onForwarded, myId }: {
  message?: ChatMessageDto | null;
  /** Several messages of one conversation, selected: forwarded together (see forwardChatMessages). */
  messages?: ChatMessageDto[] | null;
  onClose: () => void;
  /** Sent: after the dialog closes. */
  onForwarded?: () => void;
  myId: number | undefined;
}) {
  const { t } = useLocale();
  const batch = messages !== null && messages.length > 0;
  const shown = useMemo(() => (batch ? [...messages].sort((a, b) => a.id - b.id) : message ? [message] : []), [batch, messages, message]);
  const open = shown.length > 0;
  const { currentData } = useGetConversationPagesInfiniteQuery({ search: "" }, { skip: !open });
  const recent = useMemo(() => {
    if (shown.length === 0) return [];
    return (currentData?.pages ?? [])
      .flatMap((page) => page.items)
      .filter((conversation) => {
        const can = groupPermissions(conversation);
        return can.send && shown.every((one) => canSendContent(can, one.content, one.attachments.map((a) => a.kind)));
      })
      .slice(0, 12);
  }, [currentData, shown]);
  const [conversationIds, setConversationIds] = useState<number[]>([]);
  const [people, setPeople] = useState<PickedPerson[]>([]);
  const [forwardOne, { isLoading: isForwardingOne }] = useForwardChatMessageMutation();
  const [forwardMany, { isLoading: isForwardingMany }] = useForwardChatMessagesMutation();
  const shownKey = shown.map((one) => one.id).join(",");
  const [shownFor, setShownFor] = useState("");

  if (shownKey !== shownFor) {
    setShownFor(shownKey);
    setConversationIds([]);
    setPeople([]);
  }

  const count = conversationIds.length + people.length;
  const toggleConversation = (id: number) =>
    setConversationIds((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));

  async function send() {
    if (shown.length === 0) return;
    const userIds = people.map((person) => person.userId);
    try {
      if (batch) {
        await forwardMany({
          id: shown[0].conversationId,
          forwardChatMessagesCommand: { messageIds: shown.map((one) => one.id), conversationIds, userIds },
        }).unwrap();
        toast.success(t(pluralKey("messages.select.forwarded", shown.length)).replace("{count}", String(shown.length)));
      } else {
        await forwardOne({ messageId: shown[0].id, forwardChatMessageCommand: { conversationIds, userIds } }).unwrap();
        toast.success(t("messages.forwarded"));
      }
      onClose();
      onForwarded?.();
    } catch (failure) {
      toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
    }
  }

  const preview = (one: ChatMessageDto) => one.content || attachmentsLabel(one.attachments.map((a) => a.kind), t);

  return (
    <Modal.Backdrop isOpen={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <Modal.Container size="md" placement="center" scroll="inside">
        <Modal.Dialog className="max-h-[min(42rem,calc(100dvh-2rem))]">
          <Modal.CloseTrigger aria-label={t("messages.close")} />
          <Modal.Header>
            <Modal.Heading>
              {batch ? t(pluralKey("messages.select.forwardTitle", shown.length)).replace("{count}", String(shown.length)) : t("messages.forwardTitle")}
            </Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex min-h-0 flex-col gap-3">
            {shown.length === 1 && (
              <p className="line-clamp-2 shrink-0 rounded-xl bg-default px-3 py-2 text-sm text-muted">{preview(shown[0])}</p>
            )}
            {shown.length > 1 && (
              <div data-testid="forward-preview" className="shrink-0 rounded-xl bg-default px-3 py-2 text-sm text-muted">
                <p className="font-medium text-foreground">
                  {t(pluralKey("messages.select.forwardPreview", shown.length)).replace("{count}", String(shown.length))}
                </p>
                <p className="line-clamp-2">{shown.map(preview).filter(Boolean).join(" · ")}</p>
              </div>
            )}
            {recent.length > 0 && (
              <section className="shrink-0">
                <h3 className="mb-1 text-xs font-medium text-muted">{t("messages.recentConversations")}</h3>
                <ul className="flex flex-col gap-0.5">
                  {recent.map((conversation) => {
                    const picked = conversationIds.includes(conversation.id);
                    return (
                      <li key={conversation.id}>
                        <button
                          type="button"
                          aria-pressed={picked}
                          disabled={!picked && count >= MAX_TARGETS}
                          onClick={() => toggleConversation(conversation.id)}
                          className="flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left outline-none hover:bg-default focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
                        >
                          <ConversationAvatar conversation={conversation} size="sm" />
                          <span className="min-w-0 flex-1 truncate text-sm">{conversationName(conversation, t)}</span>
                          <span aria-hidden className={`flex size-5 items-center justify-center rounded-full border ${picked ? "border-accent bg-accent text-accent-foreground" : "border-border"}`}>
                            {picked && <Check className="size-3" />}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            <section className="flex min-h-0 flex-col gap-1">
              <h3 className="text-xs font-medium text-muted">{t("messages.colleagues")}</h3>
              <PickedChips people={people} onRemove={(userId) => setPeople((current) => current.filter((p) => p.userId !== userId))} />
              <PeoplePicker
                autoFocus={false}
                selected={people}
                exclude={myId ? [myId] : []}
                onPick={(person) => {
                  if (count >= MAX_TARGETS && !people.some((p) => p.userId === person.userId)) return;
                  setPeople((current) => togglePerson(current, person));
                }}
              />
            </section>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" onPress={onClose}>{t("messages.cancel")}</Button>
            <Button isDisabled={count === 0} isPending={isForwardingOne || isForwardingMany} onPress={() => void send()}>
              {count > 0 ? t("messages.forwardTo").replace("{count}", String(count)) : t("messages.forward")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
