"use client";

import { useId, useState } from "react";
import { Checkbox, Description, Label, Radio, RadioGroup, toast } from "@heroui/react";
import { ChevronDown } from "@gravity-ui/icons";
import { useAppDispatch } from "@/core/hooks";
import {
  portalApi,
  useUpdateGroupHistoryVisibilityMutation,
  useUpdateGroupPermissionsMutation,
  type ConversationDto,
  type GroupMemberPermissionsDto,
} from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { useLocale } from "@/shared/i18n";
import { ALL_ALLOWED, MEDIA_PERMISSIONS } from "../lib/groupRoles";

type Permission = keyof GroupMemberPermissionsDto;

/** Every permission, as the server takes them: all at once. */
const PERMISSIONS = Object.keys(ALL_ALLOWED) as Permission[];

/** A box ticked: its new state, whether it is still being saved, the conversation it was ticked on, and its request. */
type Change = { value: boolean; saving: boolean; base: ConversationDto; request: object };

/**
 * Whether people added to the group from now on see the messages from before they were added (Telegram's "Chat history
 * for new members"), as the leader sees it and changes it: saved the moment it is chosen and shown at once, the
 * conversation updated where it is kept when the server agrees, and back (with why) when it does not. It never changes
 * what those already in the group see.
 */
function useHistoryVisibility(conversation: ConversationDto) {
  const { t } = useLocale();
  const dispatch = useAppDispatch();
  const [update] = useUpdateGroupHistoryVisibilityMutation();
  // The choice made, over what the conversation says, as the boxes' (see useMemberPermissions).
  const [chosen, setChosen] = useState<Change | null>(null);
  const shown = chosen && (chosen.saving || chosen.base === conversation) ? chosen.value : conversation.newMembersSeeHistory ?? true;

  async function change(value: boolean) {
    if (value === shown) return;
    const request = {};
    setChosen({ value, saving: true, base: conversation, request });
    // A later choice is left alone.
    const settle = (saved: boolean) =>
      setChosen((current) => (current?.request === request ? (saved ? { ...current, saving: false } : null) : current));
    try {
      await update({ id: conversation.id, updateGroupHistoryVisibilityCommand: { newMembersSeeHistory: value } }).unwrap();
      settle(true);
      dispatch(portalApi.util.updateQueryData("getConversation", { id: conversation.id }, (target) => {
        target.newMembersSeeHistory = value;
      }));
    } catch (failure) {
      settle(false);
      toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
    }
  }

  return { shown, change };
}

export type HistoryVisibility = ReturnType<typeof useHistoryVisibility>;

/**
 * What members of a group may do, as the leader sees it and changes it (Telegram's member permissions). Each change is
 * saved the moment it is made and shows at once; the conversation is updated where it is kept when the server agrees,
 * and the boxes go back (with why) when it does not. The server takes all ten at once, so each request carries the
 * others as the reader sees them, changes still on their way included. Kept by the info panel, so a change still on its
 * way is not forgotten when the checklist is closed.
 */
export function useMemberPermissions(conversation: ConversationDto) {
  const { t } = useLocale();
  const dispatch = useAppDispatch();
  const [update] = useUpdateGroupPermissionsMutation();
  // The boxes ticked, over what the conversation says: while saving, and once saved until the conversation itself
  // changes (it is patched below, or read again), so a saved box does not flick back meanwhile.
  const [changes, setChanges] = useState<Partial<Record<Permission, Change>>>({});
  // Kept here with the boxes, shown under them in the same view.
  const history = useHistoryVisibility(conversation);
  const rules = conversation.memberPermissions ?? ALL_ALLOWED;
  const shown = (key: Permission) => {
    const ticked = changes[key];
    return ticked && (ticked.saving || ticked.base === conversation) ? ticked.value : rules[key];
  };
  const allowed = PERMISSIONS.filter(shown).length;

  async function change(updates: Partial<Record<Permission, boolean>>) {
    const keys = Object.keys(updates) as Permission[];
    const permissions = Object.fromEntries(PERMISSIONS.map((key) => [key, updates[key] ?? shown(key)])) as GroupMemberPermissionsDto;
    const request = {};
    setChanges((current) => ({
      ...current,
      ...Object.fromEntries(keys.map((key) => [key, { value: updates[key]!, saving: true, base: conversation, request }])),
    }));
    // A later change of the same box is left alone.
    const settle = (saved: boolean) =>
      setChanges((current) => {
        const next = { ...current };
        for (const key of keys) {
          const mine = current[key];
          if (mine?.request === request) next[key] = saved ? { ...mine, saving: false } : undefined;
        }
        return next;
      });
    try {
      await update({ id: conversation.id, groupMemberPermissionsDto: permissions }).unwrap();
      settle(true);
      dispatch(portalApi.util.updateQueryData("getConversation", { id: conversation.id }, (target) => {
        target.memberPermissions = { ...(target.memberPermissions ?? ALL_ALLOWED), ...updates };
      }));
    } catch (failure) {
      settle(false);
      toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
    }
  }

  return { shown, change, allowed, total: PERMISSIONS.length, history };
}

export type MemberPermissions = ReturnType<typeof useMemberPermissions>;

/** What each box says. */
const LABELS: Record<Permission, string> = {
  sendMessages: "messages.perm.sendMessages",
  sendPhotos: "messages.perm.sendPhotos",
  sendVideos: "messages.perm.sendVideos",
  sendFiles: "messages.perm.sendFiles",
  sendLinks: "messages.perm.sendLinks",
  sendPolls: "messages.perm.sendPolls",
  sendReactions: "messages.perm.sendReactions",
  addMembers: "messages.perm.addMembers",
  pinMessages: "messages.perm.pinMessages",
  changeInfo: "messages.perm.changeInfo",
};
/** The rows after "Gửi nội dung", in the order shown. */
const AFTER_MEDIA: Permission[] = ["sendReactions", "addMembers", "pinMessages", "changeInfo"];

/** A box and its label as one row (at least 44px high), the whole row ticking it. */
function PermissionRow({ label, isSelected, isIndeterminate, onChange, inset = false }: {
  label: string;
  isSelected: boolean;
  isIndeterminate?: boolean;
  onChange: (value: boolean) => void;
  inset?: boolean;
}) {
  return (
    <Checkbox isSelected={isSelected} isIndeterminate={isIndeterminate} onChange={onChange} className="min-w-0 flex-1">
      <Checkbox.Content className={`flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl py-2 pe-2 text-sm hover:bg-default ${inset ? "ps-9" : "ps-2"}`}>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        {label}
      </Checkbox.Content>
    </Checkbox>
  );
}

/** One choice of the history setting: its name, and under it what it means. */
function HistoryOption({ value, label, hint }: { value: string; label: string; hint: string }) {
  return (
    <Radio value={value} className="rounded-xl px-2 py-1.5 hover:bg-default">
      <Radio.Content className="flex min-h-8 w-full cursor-pointer items-center gap-3 text-sm">
        <Radio.Control>
          <Radio.Indicator />
        </Radio.Control>
        {label}
      </Radio.Content>
      <Description className="ps-8 text-xs">{hint}</Description>
    </Radio>
  );
}

/**
 * Below the checklist, apart from it (it is about the group, not what members may do): whether people added from now on
 * see the messages from before, Visible or Hidden, and that it only counts for those added after it is changed.
 */
function GroupHistoryVisibility({ history }: { history: HistoryVisibility }) {
  const { t } = useLocale();
  return (
    <section className="mt-5">
      <RadioGroup
        variant="secondary"
        value={history.shown ? "visible" : "hidden"}
        onChange={(value) => void history.change(value === "visible")}
        className="gap-0"
      >
        <Label className="mb-1 px-2 text-xs font-medium text-muted">{t("messages.history.title")}</Label>
        <HistoryOption value="visible" label={t("messages.history.visible")} hint={t("messages.history.visibleHint")} />
        <HistoryOption value="hidden" label={t("messages.history.hidden")} hint={t("messages.history.hiddenHint")} />
      </RadioGroup>
      <p className="mt-2 px-2 text-xs text-muted">{t("messages.history.note")}</p>
    </section>
  );
}

/**
 * The leader's checklist of what members may do: sending messages; sending content, whose five kinds open below it
 * (its box ticks or clears all five, and is half-ticked when only some are allowed); reacting; adding people; pinning;
 * changing the group's name and photo. The leader and deputies are never limited by it. Under it, apart, whether new
 * members see the history (GroupHistoryVisibility).
 */
export function GroupPermissionsChecklist({ permissions }: { permissions: MemberPermissions }) {
  const { t } = useLocale();
  const { shown, change } = permissions;
  const headingId = useId();
  const mediaId = useId();
  const [mediaOpen, setMediaOpen] = useState(false);
  const media = MEDIA_PERMISSIONS.filter(shown).length;
  const row = (key: Permission, inset = false) => (
    <li key={key}>
      <PermissionRow label={t(LABELS[key])} isSelected={shown(key)} inset={inset} onChange={(value) => void change({ [key]: value })} />
    </li>
  );

  return (
    <>
      <section aria-labelledby={headingId}>
        <h4 id={headingId} className="mb-1 px-2 text-xs font-medium text-muted">{t("messages.perm.heading")}</h4>
        <ul className="flex flex-col">
          {row("sendMessages")}
          <li className="flex items-center">
            <PermissionRow
              label={t("messages.perm.sendMedia")}
              isSelected={media === MEDIA_PERMISSIONS.length}
              isIndeterminate={media > 0 && media < MEDIA_PERMISSIONS.length}
              onChange={(value) => void change(Object.fromEntries(MEDIA_PERMISSIONS.map((key) => [key, value])))}
            />
            <button
              type="button"
              aria-expanded={mediaOpen}
              aria-controls={mediaOpen ? mediaId : undefined}
              aria-label={t("messages.perm.mediaKinds").replace("{count}", String(media)).replace("{total}", String(MEDIA_PERMISSIONS.length))}
              onClick={() => setMediaOpen((open) => !open)}
              className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl px-2 text-sm text-muted outline-none hover:bg-default focus-visible:ring-2 focus-visible:ring-focus"
            >
              <span aria-hidden>{media}/{MEDIA_PERMISSIONS.length}</span>
              <ChevronDown aria-hidden className={`size-4 transition-transform motion-reduce:transition-none ${mediaOpen ? "rotate-180" : ""}`} />
            </button>
          </li>
          {mediaOpen && (
            <li>
              <ul id={mediaId} aria-label={t("messages.perm.sendMedia")} className="flex flex-col">
                {MEDIA_PERMISSIONS.map((key) => row(key, true))}
              </ul>
            </li>
          )}
          {AFTER_MEDIA.map((key) => row(key))}
        </ul>
        <p className="mt-3 px-2 text-xs text-muted">{t("messages.perm.managersNote")}</p>
      </section>
      <GroupHistoryVisibility history={permissions.history} />
    </>
  );
}
