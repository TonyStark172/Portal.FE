"use client";

import { useMemo, useState, type ReactNode } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { Alert, Button, Dropdown, Input, Label, Modal, SearchField, Skeleton, Spinner, TextField, toast, type Key } from "@heroui/react";
import {
  ArrowLeft,
  ArrowRightFromSquare,
  Ban,
  Bell,
  BellSlash,
  Camera,
  ChevronRight,
  File,
  Link,
  Magnifier,
  Pencil,
  PersonPlus,
  PersonsLock,
  Picture,
  Pin,
  PinSlash,
  Stopwatch,
  TrashBin,
  Xmark,
} from "@gravity-ui/icons";
import { useAppDispatch } from "@/core/hooks";
import { useCurrentUser } from "@/features/auth";
import {
  portalApi,
  useAddConversationMembersMutation,
  useClearConversationMutation,
  useDeleteGroupPhotoMutation,
  useDissolveGroupMutation,
  useGetMyProfileQuery,
  useGetPinnedChatMessagesQuery,
  useGetSharedChatContentCountsQuery,
  useLeaveConversationMutation,
  useRemoveConversationMemberMutation,
  useRenameConversationMutation,
  useSetConversationMemberRoleMutation,
  useSetConversationMutedMutation,
  useTransferGroupLeadershipMutation,
  useUnpinAllChatMessagesMutation,
  useUnpinChatMessageMutation,
  type ChatMessageDto,
  type ConversationDto,
} from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import { useLoadMore } from "@/features/posts/hooks/useLoadMore";
import { useAvatarPicker } from "@/features/profile";
import { usePresenceClock } from "@/shared/realtime/presence";
import { useSearchChatMessagePagesInfiniteQuery, useUploadGroupPhotoMutation } from "../api";
import { useUnexpired } from "../hooks/useUnexpired";
import { clockTime, listTime } from "../lib/messageTime";
import { excerptAround, excerptStart, MIN_SEARCH_LENGTH, searchTerms } from "../lib/searchText";
import { attachmentsLabel, conversationName, isActiveNow, lastActiveLabel, memberName, richText } from "../lib/messageText";
import { groupPermissions, isDissolved } from "../lib/groupRoles";
import { autoDeleteLabel, canChangeAutoDelete } from "../lib/autoDelete";
import { AutoDeleteSettings } from "./AutoDeleteSettings";
import { filledSharedTabs, SHARED_TABS, sharedCount, type SharedTab } from "../lib/sharedPages";
import { ConfirmAction } from "./ConfirmAction";
import { ConversationAvatar, PresenceDot } from "./ConversationAvatar";
import { GroupRoleBadge, MemberActionsMenu, memberActions, sortMembers, type MemberAction } from "./GroupMembers";
import { GroupPermissionsChecklist, useMemberPermissions } from "./GroupPermissions";
import { LeaveGroupDialog } from "./LeaveGroupDialog";
import { MAX_GROUP_NAME_LENGTH } from "./NewConversationDialog";
import { PeoplePicker, PickedChips, togglePerson, useDebounced, type PickedPerson } from "./PeoplePicker";

/** The panels beside a conversation; "media", "files" and "links" are the tabs of what was shared. */
export type SidePanel = "info" | "pinned" | "search" | "media" | "files" | "links";

const fail = (failure: unknown, fallback: string) => toast.danger(toApiProblem(failure).detail ?? fallback);

/**
 * A panel by the conversation: a title, a way back where it was opened from, and ✕. As Telegram's right column it
 * follows the room the conversation has (its container): docked beside it from 45rem, so the conversation keeps 25rem;
 * else floating over its end side, the conversation keeping its width beneath; and below 25rem covering it.
 */
export function PanelFrame({ title, onBack, onClose, children, bodyClassName = "p-3" }: {
  title: string;
  onBack?: () => void;
  onClose: () => void;
  children: ReactNode;
  bodyClassName?: string;
}) {
  const { t } = useLocale();
  return (
    <aside data-side-panel className="absolute inset-0 z-20 flex flex-col border-separator bg-background @min-[25rem]/thread:start-auto @min-[25rem]/thread:w-80 @min-[25rem]/thread:border-s @min-[25rem]/thread:shadow-xl @min-[45rem]/thread:static @min-[45rem]/thread:shrink-0 @min-[45rem]/thread:shadow-none">
      <header className="flex items-center gap-2 border-b border-separator px-3 py-2.5">
        {onBack && (
          <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.backToInfo")} onPress={onBack}>
            <ArrowLeft className="size-4" />
          </Button>
        )}
        <h3 className="flex-1 text-sm font-semibold">{title}</h3>
        <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.close")} onPress={onClose}>
          <Xmark className="size-4" />
        </Button>
      </header>
      <div className={`min-h-0 flex-1 overflow-y-auto scrollbar ${bodyClassName}`}>{children}</div>
    </aside>
  );
}

/** A message in a side list (pinned, search results): who, when, what; pressing it takes to it in the conversation. */
function MessageRow({ message, conversation, myId, onOpen, end, terms }: {
  message: ChatMessageDto;
  conversation: ConversationDto;
  myId: number | undefined;
  onOpen: () => void;
  end?: ReactNode;
  /** The words a search found it by: marked in its text, which is cut around the first of them. */
  terms?: string[];
}) {
  const { t, locale } = useLocale();
  const sender = conversation.members.find((member) => member.userId === message.senderId);
  const text = message.kind === "Poll" ? `📊 ${message.content}` : message.content || attachmentsLabel(message.attachments.map((a) => a.kind), t);
  // Cut around the words found, its mentions move with the cut ("…" before it counts one); those cut through are left out.
  const start = terms ? excerptStart(text, terms) : 0;
  const shift = (start > 0 ? 1 : 0) - start;
  const mentions = conversation.isGroup && message.kind === "Text" && message.content
    ? (message.mentions ?? []).map((mention) => ({ ...mention, offset: mention.offset + shift }))
    : null;
  return (
    <li className="flex items-start gap-2 rounded-xl p-1.5 hover:bg-default">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus">
        <UserAvatar fullName={message.senderId === myId ? t("messages.you") : sender?.fullName} avatarUrl={message.senderId === myId ? null : sender?.avatarUrl} size="sm" />
        <span className="flex min-w-0 flex-col">
          <span className="text-xs text-muted">
            {memberName(message.senderId, conversation.members, myId, t)} · {listTime(message.sentAt, locale)} {clockTime(message.sentAt, locale)}
          </span>
          <span className="line-clamp-3 whitespace-pre-wrap break-words text-sm">
            {richText(terms ? excerptAround(text, terms) : text, {
              mentions,
              terms,
              myId,
              highlightMine: message.senderId !== myId,
              links: false,
            })}
          </span>
        </span>
      </button>
      {end}
    </li>
  );
}

/**
 * The conversation's pins, newest pin first: pressing one takes to it. Those who may pin (the group's rule, as Telegram's
 * pin_messages) can unpin each, and all at once (after a question) when there are at least two.
 */
export function PinnedPanel({ conversation, myId, onJumpTo, onUnpinned, onClose }: {
  conversation: ConversationDto;
  myId: number | undefined;
  onJumpTo: (messageId: number) => void;
  /** Pins taken off here. */
  onUnpinned?: (...messageIds: number[]) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const dispatch = useAppDispatch();
  const { currentData: loaded, isLoading } = useGetPinnedChatMessagesQuery({ id: conversation.id });
  // Those whose time has come (auto-delete) leave at once.
  const currentData = useUnexpired(loaded);
  const [unpin] = useUnpinChatMessageMutation();
  const [unpinAll, { isLoading: isUnpinningAll }] = useUnpinAllChatMessagesMutation();
  const [askingAll, setAskingAll] = useState(false);
  const canPin = groupPermissions(conversation).pin;
  const count = currentData?.length ?? 0;
  const confirmUnpinAll = () => {
    const ids = currentData?.map((message) => message.id) ?? [];
    unpinAll({ id: conversation.id }).unwrap()
      .then(() => {
        // Empty at once; the list is read again all the same.
        dispatch(portalApi.util.updateQueryData("getPinnedChatMessages", { id: conversation.id }, () => []));
        toast.success(t("messages.unpinAllDone"));
        onUnpinned?.(...ids);
      })
      .catch((failure) => fail(failure, t("common.genericError")))
      .finally(() => setAskingAll(false));
  };
  return (
    <PanelFrame title={t("messages.pinnedTitle")} onClose={onClose}>
      {isLoading && <Spinner size="sm" className="mx-auto" />}
      {currentData?.length === 0 && <p className="p-4 text-center text-sm text-muted">{t("messages.noPinned")}</p>}
      {canPin && count >= 2 && (
        <Button size="sm" variant="secondary" fullWidth className="mb-2" onPress={() => setAskingAll(true)}>
          <PinSlash className="size-4" />
          {t("messages.unpinAll")}
        </Button>
      )}
      <ul className="flex flex-col gap-1">
        {currentData?.map((message) => (
          <MessageRow
            key={message.id}
            message={message}
            conversation={conversation}
            myId={myId}
            onOpen={() => onJumpTo(message.id)}
            end={canPin && (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={t("messages.action.unpin")}
                onPress={() => unpin({ messageId: message.id }).unwrap().then(() => onUnpinned?.(message.id)).catch((f) => fail(f, t("common.genericError")))}
              >
                <PinSlash className="size-4" />
              </Button>
            )}
          />
        ))}
      </ul>
      {askingAll && (
        <ConfirmAction
          title={t("messages.unpinAllTitle")}
          message={t("messages.unpinAllConfirm").replace("{count}", String(count))}
          confirmLabel={t("messages.unpinAll")}
          isPending={isUnpinningAll}
          onConfirm={confirmUnpinAll}
          onClose={() => setAskingAll(false)}
        />
      )}
    </PanelFrame>
  );
}

export function SearchPanel({ conversation, myId, onJumpTo, onClose }: {
  conversation: ConversationDto;
  myId: number | undefined;
  onJumpTo: (messageId: number) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [text, setText] = useState("");
  const typed = text.trim();
  // Asked for a moment after the typing stops; what was found for an earlier text stays in memory, so going back to it
  // (deleting a letter) shows it at once.
  const term = useDebounced(typed, 250);
  const enough = typed.length >= MIN_SEARCH_LENGTH;
  const { currentData, isError, refetch, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } =
    useSearchChatMessagePagesInfiniteQuery(term.length >= MIN_SEARCH_LENGTH ? { conversationId: conversation.id, text: term } : skipToken);
  const sentinel = useLoadMore({ hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage });
  const terms = useMemo(() => searchTerms(term), [term]);
  const results = useMemo(() => currentData?.pages.flatMap((page) => page.items), [currentData]);
  // On their way: the text changed and has not been asked for yet, or the answer has not come.
  const waiting = enough && (typed !== term || (results === undefined && !isError));

  return (
    <PanelFrame title={t("messages.searchTitle")} onClose={onClose}>
      <SearchField autoFocus aria-label={t("messages.searchInConversation")} value={text} onChange={setText} variant="secondary" fullWidth>
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder={t("messages.searchInConversation")} />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      <div className="mt-2" aria-busy={waiting}>
        {typed !== "" && !enough && <p className="p-4 text-center text-sm text-muted">{t("messages.searchMinLength")}</p>}
        {waiting && <ResultSkeletons count={5} label={t("messages.searching")} />}
        {enough && !waiting && isError && results === undefined && (
          <Alert status="danger">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{t("messages.searchError")}</Alert.Title>
            </Alert.Content>
            <Button size="sm" variant="secondary" onPress={() => void refetch()}>{t("common.retry")}</Button>
          </Alert>
        )}
        {enough && !waiting && results !== undefined && (
          <>
            <p className="px-1.5 pb-1 text-xs text-muted" role="status">
              {results.length === 0
                ? t("messages.noResults")
                : t(hasNextPage ? "messages.searchCountMore" : "messages.searchCount").replace("{count}", String(results.length))}
            </p>
            <ul className="flex flex-col gap-1">
              {results.map((message) => (
                <MessageRow key={message.id} message={message} conversation={conversation} myId={myId} terms={terms} onOpen={() => onJumpTo(message.id)} />
              ))}
            </ul>
            {/* While more remain the list ends in placeholders; reaching them reads the next page. */}
            {hasNextPage && !isFetchNextPageError && (
              <div ref={sentinel}>
                <ResultSkeletons count={2} label={t("messages.searching")} />
              </div>
            )}
            {isFetchNextPageError && !isFetchingNextPage && (
              <div className="flex items-center justify-center gap-3 py-2 text-sm text-muted">
                {t("messages.searchError")}
                <Button size="sm" variant="secondary" onPress={() => void fetchNextPage()}>{t("common.retry")}</Button>
              </div>
            )}
          </>
        )}
      </div>
    </PanelFrame>
  );
}

/** Rows in the shape of the results, while they are on their way. */
function ResultSkeletons({ count, label }: { count: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-1">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-start gap-2 p-1.5">
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
            <Skeleton className="h-3 w-2/5 rounded-full" />
            <Skeleton className={`h-3.5 rounded-full ${i % 2 ? "w-3/5" : "w-11/12"}`} />
          </div>
        </div>
      ))}
    </div>
  );
}

function PanelButton({ icon, children, onPress, danger = false, end }: {
  icon: ReactNode;
  children: ReactNode;
  onPress: () => void;
  danger?: boolean;
  /** Said after the label, at the row's end (a summary, an arrow). */
  end?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left text-sm outline-none hover:bg-default focus-visible:ring-2 focus-visible:ring-focus ${danger ? "text-danger" : ""}`}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-default [&>svg]:size-4">{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {end && <span className="flex shrink-0 items-center gap-1 text-xs text-muted [&>svg]:size-4">{end}</span>}
    </button>
  );
}

const SHARED_ENTRIES: Record<SharedTab, { icon: ReactNode; label: string }> = {
  media: { icon: <Picture />, label: "messages.sharedMedia" },
  files: { icon: <File />, label: "messages.sharedFiles" },
  links: { icon: <Link />, label: "messages.sharedLinks" },
};

/**
 * The details' ways into what was shared, as on Telegram: each says how many it holds, a kind with none is left out, and
 * when nothing was shared at all the section says so. While the counts are on their way (or could not be read) the three
 * are there as before there were counts. The counts are read with the conversation's details, so a message that comes
 * changes them.
 */
function SharedEntries({ conversationId, onOpenPanel }: { conversationId: number; onOpenPanel: (panel: SidePanel) => void }) {
  const { t, locale } = useLocale();
  const { currentData: counts } = useGetSharedChatContentCountsQuery({ id: conversationId });
  const filled = filledSharedTabs(counts);
  return (
    <section className="mt-3">
      <h4 className="mb-1 text-xs font-medium text-muted">{t("messages.sharedTitle")}</h4>
      {filled?.length === 0 ? (
        <p className="px-2 py-1.5 text-sm text-muted">{t("messages.shared.nothingYet")}</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {(filled ?? SHARED_TABS).map((tab) => (
            <PanelButton
              key={tab}
              icon={SHARED_ENTRIES[tab].icon}
              onPress={() => onOpenPanel(tab)}
              end={counts && <span className="tabular-nums">{sharedCount(counts, tab).toLocaleString(locale)}</span>}
            >
              {t(SHARED_ENTRIES[tab].label)}
            </PanelButton>
          ))}
        </div>
      )}
    </section>
  );
}

/** A question the panel is asking before doing something: about the whole conversation, or about one member. */
type Confirming = "leave" | "clear" | "dissolve" | "removePhoto" | { remove: number } | { transfer: number };

/**
 * The conversation's details: who is in it (and who is active), muting, its pinned messages and a search; for a group
 * its members by role, and what the reader's role lets them do (see groupPermissions): renaming it, changing or removing
 * its photo and adding people when allowed, appointing deputies, handing it over, setting what members may do and dissolving it as its leader,
 * removing people as a manager; leaving it (the leader names who takes over); deleting it on one's own side. A
 * dissolved group says so and offers none of the managing, only muting, deleting one's own copy and leaving. What
 * members may do is a checklist of its own, opened from a row here, inside the same panel; so is the auto-delete time
 * (Telegram's "Auto-delete messages"), for those who may change it (see canChangeAutoDelete). Those who may not see the
 * time, when there is one, without a way to change it.
 */
export function InfoPanel({ conversation, myId, onOpenPanel, onLeft, onClose }: {
  conversation: ConversationDto;
  myId: number | undefined;
  onOpenPanel: (panel: SidePanel) => void;
  onLeft: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  // Renewed every 30 seconds: dots and "active …" lines move on by themselves as leases run out.
  const presenceNow = usePresenceClock();
  // The reader, for their own row among the members (the conversation lists only the others).
  const { user } = useCurrentUser();
  const { currentData: profile } = useGetMyProfileQuery(undefined, { skip: !conversation.isGroup || myId === undefined });
  const [setMuted] = useSetConversationMutedMutation();
  const [rename, { isLoading: isRenaming }] = useRenameConversationMutation();
  const [addMembers, { isLoading: isAdding }] = useAddConversationMembersMutation();
  const [removeMember, { isLoading: isRemoving }] = useRemoveConversationMemberMutation();
  const [setRole] = useSetConversationMemberRoleMutation();
  const [transfer, { isLoading: isTransferring }] = useTransferGroupLeadershipMutation();
  const [dissolve, { isLoading: isDissolving }] = useDissolveGroupMutation();
  const [leave, { isLoading: isLeaving }] = useLeaveConversationMutation();
  const [clear, { isLoading: isClearing }] = useClearConversationMutation();
  const [uploadPhoto, { isLoading: isUploadingPhoto }] = useUploadGroupPhotoMutation();
  const [deletePhoto, { isLoading: isDeletingPhoto }] = useDeleteGroupPhotoMutation();
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const [toAdd, setToAdd] = useState<PickedPerson[]>([]);
  const [confirm, setConfirm] = useState<Confirming | null>(null);
  // The leader leaving: they first choose who leads after them.
  const [handingOver, setHandingOver] = useState(false);
  // The checklist of what members may do, shown in place of the details (the leader's only).
  const [showingPermissions, setShowingPermissions] = useState(false);
  // The auto-delete choices, shown in place of the details.
  const [showingAutoDelete, setShowingAutoDelete] = useState(false);
  const permissions = useMemberPermissions(conversation);
  // A picked photo, fitted into the circle, is uploaded at once.
  const photoPicker = useAvatarPicker(
    (photo) =>
      void uploadPhoto({ id: conversation.id, photo }).unwrap()
        .then(() => toast.success(t("messages.photo.changed")))
        .catch((failure) => fail(failure, t("messages.photo.changeFailed"))),
    { title: t("messages.photo.edit") },
  );

  const can = groupPermissions(conversation);
  const dissolved = conversation.isGroup && isDissolved(conversation);
  const canAutoDelete = canChangeAutoDelete(conversation);
  const autoDelete = autoDeleteLabel(conversation.autoDeleteSeconds, t);
  const members = useMemo(() => sortMembers(conversation.members, locale), [conversation.members, locale]);
  const deputies = conversation.members.filter((member) => member.role === "Deputy").length;
  const nameOf = (userId: number) => conversation.members.find((member) => member.userId === userId)?.fullName ?? "";

  const toggleMute = () =>
    setMuted({ id: conversation.id, setConversationMutedCommand: { muted: !conversation.isMuted } }).unwrap()
      .then(() => toast.success(t(conversation.isMuted ? "messages.unmuted" : "messages.muted")))
      .catch((failure) => fail(failure, t("common.genericError")));

  async function saveName() {
    try {
      await rename({ id: conversation.id, renameConversationCommand: { name: newName.trim() } }).unwrap();
      setRenaming(false);
    } catch (failure) {
      fail(failure, t("common.genericError"));
    }
  }

  function photoAction(action: Key) {
    if (action === "change") photoPicker.open();
    else setConfirm("removePhoto");
  }

  async function saveMembers() {
    try {
      await addMembers({ id: conversation.id, addConversationMembersCommand: { userIds: toAdd.map((p) => p.userId) } }).unwrap();
      setAdding(false);
      setToAdd([]);
    } catch (failure) {
      fail(failure, t("common.genericError"));
    }
  }

  /** Appointing and dismissing are done at once (they are as easily undone); the others are asked about first. */
  function memberAction(userId: number, action: MemberAction) {
    if (action === "remove") return setConfirm({ remove: userId });
    if (action === "transfer") return setConfirm({ transfer: userId });
    const role = action === "appoint" ? "Deputy" : "Member";
    setRole({ id: conversation.id, userId, setConversationMemberRoleCommand: { role } }).unwrap()
      .then(() => toast.success(t(action === "appoint" ? "messages.deputyAppointed" : "messages.deputyDismissed").replace("{name}", nameOf(userId))))
      .catch((failure) => fail(failure, t("common.genericError")));
  }

  async function leaveGroup(newLeaderId: number | null) {
    try {
      await leave({ id: conversation.id, body: newLeaderId === null ? {} : { newLeaderId } }).unwrap();
      setConfirm(null);
      setHandingOver(false);
      onLeft();
    } catch (failure) {
      fail(failure, t("common.genericError"));
    }
  }

  async function confirmed() {
    if (!confirm) return;
    if (confirm === "leave") return leaveGroup(null);
    try {
      if (confirm === "clear") {
        await clear({ id: conversation.id }).unwrap();
        onLeft();
      } else if (confirm === "dissolve") {
        await dissolve({ id: conversation.id }).unwrap();
        toast.success(t("messages.groupDissolved"));
      } else if (confirm === "removePhoto") {
        await deletePhoto({ id: conversation.id }).unwrap();
        toast.success(t("messages.photo.removed"));
      } else if ("remove" in confirm) {
        await removeMember({ id: conversation.id, userId: confirm.remove }).unwrap();
      } else {
        await transfer({ id: conversation.id, transferGroupLeadershipCommand: { userId: confirm.transfer } }).unwrap();
        toast.success(t("messages.leadershipTransferred").replace("{name}", nameOf(confirm.transfer)));
      }
      setConfirm(null);
    } catch (failure) {
      fail(failure, t("common.genericError"));
    }
  }

  // The leader of a group that is still open cannot just leave: someone has to lead it after them.
  const startLeaving = () => (can.lead ? setHandingOver(true) : setConfirm("leave"));
  const partner = conversation.isGroup ? undefined : conversation.members[0];
  const question = confirm === null ? null : confirmQuestion(confirm, nameOf, t);

  if (showingPermissions && can.lead) {
    return (
      <PanelFrame title={t("messages.perm.title")} onBack={() => setShowingPermissions(false)} onClose={onClose}>
        <GroupPermissionsChecklist permissions={permissions} />
      </PanelFrame>
    );
  }

  if (showingAutoDelete && canAutoDelete) {
    return (
      <PanelFrame title={t("messages.autoDelete.title")} onBack={() => setShowingAutoDelete(false)} onClose={onClose}>
        <AutoDeleteSettings conversation={conversation} />
      </PanelFrame>
    );
  }

  return (
    <PanelFrame title={t("messages.info")} onClose={onClose}>
      <div className="flex flex-col items-center gap-1 pb-3 text-center">
        {can.changeInfo ? (
          <Dropdown>
            <Dropdown.Trigger
              aria-label={t("messages.photo.menu")}
              className="relative rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <ConversationAvatar conversation={conversation} size="lg" />
              <span aria-hidden className="absolute -end-0.5 -bottom-0.5 flex size-6 items-center justify-center rounded-full border-2 border-background bg-default text-foreground">
                {isUploadingPhoto ? <Spinner size="sm" className="size-3" /> : <Camera className="size-3" />}
              </span>
            </Dropdown.Trigger>
            <Dropdown.Popover placement="bottom">
              <Dropdown.Menu aria-label={t("messages.photo.menu")} onAction={photoAction}>
                <Dropdown.Item id="change" textValue={t("messages.photo.change")}>
                  <Camera className="size-4 shrink-0 text-muted" />
                  <Label>{t("messages.photo.change")}</Label>
                </Dropdown.Item>
                {conversation.photoUrl ? (
                  <Dropdown.Item id="remove" textValue={t("messages.photo.remove")} variant="danger">
                    <TrashBin className="size-4 shrink-0 text-danger" />
                    <Label>{t("messages.photo.remove")}</Label>
                  </Dropdown.Item>
                ) : null}
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        ) : (
          <ConversationAvatar conversation={conversation} size="lg" />
        )}
        <p className="mt-1 font-semibold">{conversationName(conversation, t)}</p>
        {partner && <p className="text-xs text-muted">{partner.isActive ? lastActiveLabel(partner, t, presenceNow) : t("messages.deactivated")}</p>}
        {conversation.isGroup && <p className="text-xs text-muted">{t("messages.memberCount").replace("{count}", String(conversation.members.length + 1))}</p>}
      </div>

      {dissolved && (
        <Alert status="warning" className="mb-3">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t("messages.dissolvedNotice")}</Alert.Title>
            <Alert.Description>{t("messages.dissolvedHint")}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <div className="flex flex-col gap-0.5">
        <PanelButton icon={conversation.isMuted ? <Bell /> : <BellSlash />} onPress={() => void toggleMute()}>
          {t(conversation.isMuted ? "messages.unmute" : "messages.mute")}
        </PanelButton>
        <PanelButton icon={<Magnifier />} onPress={() => onOpenPanel("search")}>{t("messages.searchTitle")}</PanelButton>
        <PanelButton icon={<Pin />} onPress={() => onOpenPanel("pinned")}>{t("messages.pinnedTitle")}</PanelButton>
        {can.changeInfo && (
          <PanelButton icon={<Pencil />} onPress={() => { setNewName(conversation.name ?? ""); setRenaming(true); }}>{t("messages.renameGroup")}</PanelButton>
        )}
        {can.lead && (
          <PanelButton
            icon={<PersonsLock />}
            onPress={() => setShowingPermissions(true)}
            end={<>{t("messages.perm.summary").replace("{count}", String(permissions.allowed)).replace("{total}", String(permissions.total))}<ChevronRight aria-hidden /></>}
          >
            {t("messages.perm.title")}
          </PanelButton>
        )}
        {canAutoDelete ? (
          <PanelButton icon={<Stopwatch />} onPress={() => setShowingAutoDelete(true)} end={<>{autoDelete}<ChevronRight aria-hidden /></>}>
            {t("messages.autoDelete.title")}
          </PanelButton>
        ) : !dissolved && conversation.autoDeleteSeconds > 0 && (
          <div className="flex items-center gap-3 rounded-xl px-2 py-2 text-sm" title={t("messages.autoDelete.readOnlyHint")}>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-default [&>svg]:size-4"><Stopwatch /></span>
            <span className="min-w-0 flex-1">{t("messages.autoDelete.title")}</span>
            <span className="shrink-0 text-xs text-muted">{autoDelete}</span>
          </div>
        )}
      </div>

      <SharedEntries conversationId={conversation.id} onOpenPanel={onOpenPanel} />

      {conversation.isGroup && (
        <section className="mt-3">
          <div className="mb-1 flex min-h-8 items-center justify-between">
            <h4 className="text-xs font-medium text-muted">{t("messages.members")}</h4>
            {can.addMembers && (
              <Button size="sm" variant="ghost" onPress={() => setAdding(true)}>
                <PersonPlus className="size-4" /> {t("messages.addMembers")}
              </Button>
            )}
          </div>
          <ul className="flex flex-col gap-0.5" aria-label={t("messages.members")}>
            {/* The reader first, shaped as the others: their own face, "Bạn" and their role (as Telegram lists "you"). */}
            <li className="flex items-center gap-2 rounded-xl px-1 py-1">
              <span className="relative inline-flex">
                <UserAvatar fullName={user?.fullName ?? t("messages.you")} avatarUrl={profile?.avatarUrl ?? null} size="sm" />
                <PresenceDot className="size-2.5" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-sm">{t("messages.you")}</span>
                  <GroupRoleBadge role={conversation.myRole} />
                </span>
                <span className="text-[0.6875rem] text-muted">{t("messages.activeNow")}</span>
              </span>
            </li>
            {members.map((member) => {
              const actions = memberActions(member, { myRole: conversation.myRole, lead: can.lead, manage: can.manage, deputies }, t);
              return (
                <li key={member.userId} className="flex items-center gap-2 rounded-xl px-1 py-1">
                  <span className="relative inline-flex">
                    <UserAvatar fullName={member.fullName} avatarUrl={member.avatarUrl} size="sm" />
                    {member.isActive && isActiveNow(member.onlineUntil, presenceNow) && <PresenceDot className="size-2.5" />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-sm">{member.fullName}</span>
                      <GroupRoleBadge role={member.role} />
                    </span>
                    <span className="text-[0.6875rem] text-muted">
                      {member.isActive ? lastActiveLabel(member, t, presenceNow) ?? "" : t("messages.deactivated")}
                    </span>
                  </span>
                  {actions.length > 0 && <MemberActionsMenu member={member} items={actions} onAction={(action) => memberAction(member.userId, action)} />}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="mt-3 flex flex-col gap-0.5 border-t border-separator pt-3">
        {conversation.isGroup && (
          <PanelButton danger icon={<ArrowRightFromSquare />} onPress={startLeaving}>{t("messages.leaveGroup")}</PanelButton>
        )}
        {can.lead && <PanelButton danger icon={<Ban />} onPress={() => setConfirm("dissolve")}>{t("messages.dissolveGroup")}</PanelButton>}
        <PanelButton danger icon={<TrashBin />} onPress={() => setConfirm("clear")}>{t("messages.clearConversation")}</PanelButton>
      </div>

      <Modal.Backdrop isOpen={renaming} onOpenChange={setRenaming}>
        <Modal.Container size="sm" placement="center">
          <Modal.Dialog>
            <Modal.CloseTrigger aria-label={t("messages.close")} />
            <Modal.Header><Modal.Heading>{t("messages.renameGroup")}</Modal.Heading></Modal.Header>
            <Modal.Body>
              <TextField autoFocus value={newName} onChange={setNewName} maxLength={MAX_GROUP_NAME_LENGTH} variant="secondary" aria-label={t("messages.groupName")}>
                <Input placeholder={t("messages.groupNamePlaceholder")} />
              </TextField>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" onPress={() => setRenaming(false)}>{t("messages.cancel")}</Button>
              <Button isDisabled={newName.trim() === ""} isPending={isRenaming} onPress={() => void saveName()}>{t("messages.save")}</Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <Modal.Backdrop isOpen={adding} onOpenChange={(open) => { setAdding(open); if (!open) setToAdd([]); }}>
        <Modal.Container size="md" placement="center" scroll="inside">
          <Modal.Dialog className="max-h-[min(40rem,calc(100dvh-2rem))]">
            <Modal.CloseTrigger aria-label={t("messages.close")} />
            <Modal.Header><Modal.Heading>{t("messages.addMembers")}</Modal.Heading></Modal.Header>
            <Modal.Body className="flex min-h-0 flex-col gap-2">
              <PickedChips people={toAdd} onRemove={(userId) => setToAdd((current) => current.filter((p) => p.userId !== userId))} />
              <PeoplePicker
                selected={toAdd}
                exclude={[...(myId ? [myId] : []), ...conversation.members.map((m) => m.userId)]}
                onPick={(person) => setToAdd((current) => togglePerson(current, person))}
              />
              {/* The group hides its history from newcomers: those added see only from the line that adds them. */}
              {!conversation.newMembersSeeHistory && <p className="px-1 text-xs text-muted">{t("messages.history.addNote")}</p>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" onPress={() => setAdding(false)}>{t("messages.cancel")}</Button>
              <Button isDisabled={toAdd.length === 0} isPending={isAdding} onPress={() => void saveMembers()}>{t("messages.add")}</Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      {photoPicker.elements}

      {handingOver && (
        <LeaveGroupDialog conversation={conversation} isPending={isLeaving} onLeave={(newLeaderId) => void leaveGroup(newLeaderId)} onClose={() => setHandingOver(false)} />
      )}

      {question && (
        <ConfirmAction
          {...question}
          isPending={isLeaving || isClearing || isRemoving || isTransferring || isDissolving || isDeletingPhoto}
          onConfirm={() => void confirmed()}
          onClose={() => setConfirm(null)}
        />
      )}
    </PanelFrame>
  );
}

/** The title, question and button of what the panel is about to do. */
function confirmQuestion(confirm: Confirming, nameOf: (userId: number) => string, t: (key: string) => string) {
  if (confirm === "leave") return { title: t("messages.leaveGroup"), message: t("messages.leaveConfirm"), confirmLabel: t("messages.leave") };
  if (confirm === "clear") return { title: t("messages.clearConversation"), message: t("messages.clearConfirm"), confirmLabel: t("messages.delete") };
  if (confirm === "dissolve") return { title: t("messages.dissolveGroupTitle"), message: t("messages.dissolveConfirm"), confirmLabel: t("messages.dissolve") };
  if (confirm === "removePhoto") return { title: t("messages.photo.removeTitle"), message: t("messages.photo.removeConfirm"), confirmLabel: t("messages.photo.removeAction") };
  if ("remove" in confirm) {
    return {
      title: t("messages.removeMemberTitle"),
      message: t("messages.removeConfirm").replace("{name}", nameOf(confirm.remove)),
      confirmLabel: t("messages.remove"),
    };
  }
  return {
    title: t("messages.transferLeadershipTitle"),
    message: t("messages.transferLeadershipConfirm").replace("{name}", nameOf(confirm.transfer)),
    confirmLabel: t("messages.transfer"),
  };
}

