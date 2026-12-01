"use client";

import { useState } from "react";
import { toast } from "@heroui/react";
import { useAppDispatch } from "@/core/hooks";
import { portalApi, useSetConversationAutoDeleteMutation, type ConversationDto } from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { useLocale } from "@/shared/i18n";
import { autoDeleteLabel } from "../lib/autoDelete";
import { AutoDeletePicker } from "./AutoDeletePicker";

/** A time chosen: its seconds, whether it is still being saved, the conversation it was chosen on, and its request. */
type Change = { seconds: number; saving: boolean; base: ConversationDto; request: object };

/**
 * A conversation's auto-delete time, as Telegram's (AutoDeletePicker: off, a day, a week, a month, or "Other…"). Saved
 * the moment it is chosen and shown at once; the conversation is updated where it is kept when the server agrees, and
 * the choice goes back (with why) when it does not. Only for those who may change it (see canChangeAutoDelete); the server adds a line saying so to the conversation.
 * It counts only for the messages sent after it.
 */
export function AutoDeleteSettings({ conversation }: { conversation: ConversationDto }) {
  const { t } = useLocale();
  const dispatch = useAppDispatch();
  const [save] = useSetConversationAutoDeleteMutation();
  const [chosen, setChosen] = useState<Change | null>(null);
  const seconds = chosen && (chosen.saving || chosen.base === conversation) ? chosen.seconds : conversation.autoDeleteSeconds;

  async function choose(value: number) {
    if (value === seconds) return;
    const request = {};
    setChosen({ seconds: value, saving: true, base: conversation, request });
    // A later choice is left alone.
    const settle = (saved: boolean) =>
      setChosen((current) => (current?.request === request ? (saved ? { ...current, saving: false } : null) : current));
    try {
      await save({ id: conversation.id, setConversationAutoDeleteCommand: { seconds: value } }).unwrap();
      settle(true);
      dispatch(portalApi.util.updateQueryData("getConversation", { id: conversation.id }, (target) => {
        target.autoDeleteSeconds = value;
      }));
      toast.success(value > 0
        ? t("messages.autoDelete.setDone").replace("{duration}", autoDeleteLabel(value, t))
        : t("messages.autoDelete.offDone"));
    } catch (failure) {
      settle(false);
      toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
    }
  }

  return (
    <section>
      <AutoDeletePicker value={seconds} onChoose={(value) => void choose(value)} label={t("messages.autoDelete.title")} />
      <p className="mt-3 px-2 text-xs text-muted">{t("messages.autoDelete.description")}</p>
    </section>
  );
}
