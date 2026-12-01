"use client";

import { useState } from "react";
import { Button, Label, Modal, Radio, RadioGroup, SearchField } from "@heroui/react";
import type { ConversationDto } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { GroupRoleBadge, sortMembers } from "./GroupMembers";

/** Whether a name holds what was typed, ignoring case and Vietnamese marks ("lan" finds "Lân"). */
const fold = (text: string) => text.normalize("NFD").replace(/\p{Mn}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLocaleLowerCase();

/**
 * Leaving a group one leads: the group cannot be left without a leader, so the reader first picks who takes over, from
 * the others still with the company (deputies first, then by name, searchable), and leaves with them named. When no
 * one else is left in the group, there is no one to pick: it says leaving dissolves the group, and leaves.
 */
export function LeaveGroupDialog({ conversation, isPending, onLeave, onClose }: {
  conversation: ConversationDto;
  isPending: boolean;
  onLeave: (newLeaderId: number | null) => void;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const alone = conversation.members.length === 0;
  const candidates = sortMembers(conversation.members.filter((member) => member.isActive), locale);
  const term = fold(search.trim());
  const shown = term ? candidates.filter((member) => fold(member.fullName).includes(term)) : candidates;

  return (
    <Modal.Backdrop isOpen isDismissable={!isPending} isKeyboardDismissDisabled={isPending} onOpenChange={(open) => !open && !isPending && onClose()}>
      <Modal.Container size="sm" placement="center" scroll="inside">
        <Modal.Dialog className="max-h-[min(36rem,calc(100dvh-2rem))]">
          <Modal.CloseTrigger aria-label={t("messages.close")} />
          <Modal.Header>
            <Modal.Heading>{t(alone ? "messages.leaveGroup" : "messages.leaderLeaveTitle")}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex min-h-0 flex-col gap-2">
            {alone ? (
              <p className="text-sm">{t("messages.lastMemberLeave")}</p>
            ) : candidates.length === 0 ? (
              <p className="text-sm">{t("messages.noSuccessor")}</p>
            ) : (
              <>
                <p className="text-sm text-muted">{t("messages.leaderLeaveHint")}</p>
                <SearchField aria-label={t("messages.searchMembers")} value={search} onChange={setSearch} variant="secondary" fullWidth>
                  <SearchField.Group>
                    <SearchField.SearchIcon />
                    <SearchField.Input placeholder={t("messages.searchMembers")} />
                    <SearchField.ClearButton />
                  </SearchField.Group>
                </SearchField>
                {shown.length === 0 && <p className="p-3 text-center text-sm text-muted">{t("messages.noMembersFound")}</p>}
                <RadioGroup
                  aria-label={t("messages.newLeader")}
                  value={picked === null ? null : String(picked)}
                  onChange={(value) => setPicked(Number(value))}
                  isDisabled={isPending}
                  className="min-h-0 overflow-y-auto scrollbar"
                >
                  {shown.map((member) => (
                    <Radio key={member.userId} value={String(member.userId)} className="rounded-xl px-2 py-1.5 hover:bg-default">
                      <Radio.Content className="flex w-full items-center gap-3">
                        <Radio.Control><Radio.Indicator /></Radio.Control>
                        <UserAvatar fullName={member.fullName} avatarUrl={member.avatarUrl} size="sm" />
                        <Label className="min-w-0 flex-1 truncate text-sm font-normal">{member.fullName}</Label>
                        <GroupRoleBadge role={member.role} />
                      </Radio.Content>
                    </Radio>
                  ))}
                </RadioGroup>
              </>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button slot="close" variant="tertiary" isDisabled={isPending}>{t("messages.cancel")}</Button>
            <Button
              variant="danger"
              isPending={isPending}
              isDisabled={!alone && picked === null}
              onPress={() => onLeave(alone ? null : picked)}
            >
              {t(alone ? "messages.leave" : "messages.leaveAndTransfer")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
