"use client";

import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from "react";
import { useStore } from "react-redux";
import { Button, Tooltip, toast } from "@heroui/react";
import { ArrowUturnCcwLeft, ChartColumn, FaceSmile, Paperclip, PaperPlane, Pencil, Persons, Xmark } from "@gravity-ui/icons";
import { FileFormatIcon } from "@/features/posts/components/AttachmentList";
import { useAppDispatch } from "@/core/hooks";
import {
  useEditChatMessageMutation,
  type ChatAttachmentDto,
  type ChatMentionDto,
  type ChatMessageDto,
  type ConversationMemberDto,
  type PostFileKind,
} from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { uploadProtected } from "@/shared/api/uploadProtected";
import { useLocale } from "@/shared/i18n";
import { UserAvatar } from "@/shared/ui/UserAvatar";
import type { SessionState } from "@/shared/session/sessionSlice";
import { readDraftWithMentions, saveDraft } from "../lib/drafts";
import { ALL_ALLOWED, canSendKind, groupPermissions, LINK_PATTERN, type GroupPermissions } from "../lib/groupRoles";
import { attachmentsLabel, LIKE, memberName } from "../lib/messageText";
import {
  candidateText,
  MAX_MENTIONS,
  mentionCandidates,
  mentionEndingAt,
  mentionQuery,
  shiftMentions,
  trimMentions,
  validMentions,
  type MentionCandidate,
} from "../lib/mentions";
import { sendMessage } from "../lib/outbox";
import { useTypingNotifier } from "../hooks/useTyping";
import { CreatePollDialog } from "./CreatePollDialog";
import { EmojiPopover } from "./EmojiPopover";

/** The same limits as Portal.BE's ConversationRules and PostFileRules. */
export const MAX_MESSAGE_LENGTH = 4000;
const MAX_ATTACHMENTS = 10;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];
const FILE_EXTENSIONS = [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".csv", ".zip"];
const MAX_SIZE: Record<PostFileKind, number> = { Image: 5 << 20, Video: 100 << 20, Attachment: 20 << 20 };
const ACCEPT: Record<PostFileKind, string[]> = { Image: IMAGE_TYPES, Video: VIDEO_TYPES, Attachment: FILE_EXTENSIONS };
const KINDS: PostFileKind[] = ["Image", "Video", "Attachment"];
/** The draft is saved this long after the last keystroke. */
const DRAFT_SAVE_MS = 500;

/** The text in the box with the mentions picked in it (ranges of the text, see mentions.ts). */
type BoxValue = { text: string; mentions: ChatMentionDto[] };
const EMPTY_BOX: BoxValue = { text: "", mentions: [] };

type Upload = { key: number; file: File; kind: PostFileKind; progress: number; preview?: string; uploaded?: ChatAttachmentDto; failed?: boolean };

function kindOf(file: File): PostFileKind | null {
  if (IMAGE_TYPES.includes(file.type)) return "Image";
  if (VIDEO_TYPES.includes(file.type)) return "Video";
  const dot = file.name.lastIndexOf(".");
  return dot >= 0 && FILE_EXTENSIONS.includes(file.name.slice(dot).toLowerCase()) ? "Attachment" : null;
}

/**
 * Why nothing can be written in a group the reader is still in: it was dissolved and is history only. (What its members
 * may not send, the box works out from their permissions.)
 */
export type ComposerClosed = "dissolved";

/** Where nothing limits what can be sent: a direct conversation's (and the box's when it is not told). */
const OPEN_PERMISSIONS = groupPermissions({ isGroup: false, myRole: "Member", memberPermissions: ALL_ALLOWED, dissolvedAt: null });

/** Why a file of each kind may not be sent, as said to the reader. */
const RESTRICTED_KIND: Record<PostFileKind, string> = {
  Image: "messages.restricted.Image",
  Video: "messages.restricted.Video",
  Attachment: "messages.restricted.Attachment",
};

/**
 * Why a message with this text and these files may not be sent where the reader has these permissions (an i18n key), or
 * null when it may: as the server, text needs sendMessages, a web address sendLinks, each file its kind's permission.
 */
export function restrictionOf(can: GroupPermissions, content: string, kinds: PostFileKind[]): string | null {
  if (content.trim() && !can.sendText) return "messages.restricted.text";
  if (LINK_PATTERN.test(content) && !can.sendLinks) return "messages.restricted.links";
  const kind = kinds.find((k) => !canSendKind(can, k));
  return kind ? RESTRICTED_KIND[kind] : null;
}

const LINKS = /https?:\/\/\S+/gi;

/** The web addresses in `text` that `original` does not have: what an edit would add. */
const addedLinks = (text: string, original: string) => (text.match(LINKS) ?? []).filter((link) => !original.includes(link));

/** What the thread around the box can ask of it. */
export type MessageComposerHandle = {
  /** Files dropped onto the thread: added as if picked (nothing while a message is edited or the user cannot send). */
  addFiles: (files: File[]) => void;
};

/**
 * The box at the bottom of a conversation: text (Enter sends, Shift+Enter a new line), emoji, files uploaded as soon as
 * they are picked or pasted, the message answered or being edited above it, and 👍 when nothing is written.
 *
 * A message sent shows in the thread at once and the box is free for the next one straight away: messages go out one
 * after the other in the background (see outbox), and one that fails is marked in the thread, not given back to the box.
 *
 * A group's members send only what its leader lets them (see groupPermissions), as the server: where they may send
 * nothing, a quiet notice says so in the box's place, as on Zalo; where they may send files or polls but no text, the
 * text field is closed and says why; the attach button picks only the kinds they may send (gone when none), and a file of
 * another kind dropped or pasted is refused; the poll button is gone without polls; a web address without links holds
 * the message up with a hint. They may still edit their own messages (the server allows it, but not to add a web
 * address while links are off), so the box comes back for an edit. In a dissolved group nothing comes back.
 */
export function MessageComposer({ ref, conversationId, members, myId, isGroup = false, canWrite, closed = null, permissions = OPEN_PERMISSIONS, replyTo, editing, onCancelReply, onCancelEdit, onSent, onEditLast, focusKey }: {
  ref?: Ref<MessageComposerHandle>;
  conversationId: number;
  /** The others in the conversation (the reader is not among them): whom "@" suggests in a group. */
  members: ConversationMemberDto[];
  /** A group: "@" mentions its members there (a direct conversation has no mentions). False when not given. */
  isGroup?: boolean;
  myId: number | undefined;
  /** Somebody can still receive it (in a direct conversation, the other person's account is active). */
  canWrite: boolean;
  /** Why the reader cannot send here, if they cannot (null: they can). */
  closed?: ComposerClosed | null;
  /** What the reader may send here (see groupPermissions); everything when not given. */
  permissions?: GroupPermissions;
  replyTo: ChatMessageDto | null;
  editing: ChatMessageDto | null;
  onCancelReply: () => void;
  onCancelEdit: () => void;
  /** A message was sent: one just written (unconfirmed still, see outbox), or a poll the server created. */
  onSent: (message: ChatMessageDto) => void;
  /** The up arrow in an empty box edits the user's last message; false when there is none to edit. */
  onEditLast?: () => boolean;
  /** Changes whenever the box should take the focus (a reply or an edit was chosen). */
  focusKey: unknown;
}) {
  const { t } = useLocale();
  const can = permissions;
  const hintId = useId();
  const store = useStore<{ session: SessionState }>();
  const readSaved = () => (myId === undefined ? EMPTY_BOX : readDraftWithMentions(myId, conversationId));
  const [{ text: draft, mentions }, setBox] = useState<BoxValue>(readSaved);
  const [uploads, setUploads] = useState<Upload[]>([]);
  // An edit being saved (a new message never holds the box up).
  const [saving, setSaving] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const nextKey = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dispatch = useAppDispatch();
  const [edit] = useEditChatMessageMutation();
  const notifyTyping = useTypingNotifier(conversationId);

  // On a reload the box can open before the user is known: their saved draft is read once they are.
  const [knownId, setKnownId] = useState(myId);
  if (knownId !== myId) {
    setKnownId(myId);
    if (myId !== undefined && draft === "" && !editing) setBox(readDraftWithMentions(myId, conversationId));
  }

  // Editing puts the message's text in the box; leaving the edit brings the saved draft back.
  const [editingId, setEditingId] = useState<number | null>(null);
  if ((editing?.id ?? null) !== editingId) {
    setEditingId(editing?.id ?? null);
    setBox(editing ? { text: editing.content, mentions: validMentions(editing.content, editing.mentions) } : readSaved());
  }

  // The draft is saved a moment after the last keystroke, and at once when an edit takes over the box or the box goes
  // away (another conversation was opened). Never the text of a message being edited.
  const pendingSave = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (myId === undefined || editing) return;
    const save = () => {
      pendingSave.current = null;
      saveDraft(myId, conversationId, draft, mentions);
    };
    pendingSave.current = save;
    const timer = setTimeout(save, DRAFT_SAVE_MS);
    return () => clearTimeout(timer);
  }, [myId, conversationId, draft, mentions, editing]);
  const isEditing = editing !== null;
  useEffect(() => {
    if (isEditing) return;
    return () => pendingSave.current?.();
  }, [isEditing]);

  useEffect(() => input.current?.focus(), [focusKey]);

  // Object URLs of image previews are let go when their upload leaves the box, and all of them with the box.
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const all = previews.current;
    return () => all.forEach((url) => URL.revokeObjectURL(url));
  }, []);
  const release = (gone: Upload[]) =>
    gone.forEach((upload) => {
      if (!upload.preview) return;
      URL.revokeObjectURL(upload.preview);
      previews.current.delete(upload.preview);
    });

  function addFiles(picked: File[]) {
    if (editing) return;
    // Files of a kind the group does not let the reader send are refused, said once for each kind.
    const refused = new Set<PostFileKind>();
    const files = picked.filter((file) => {
      const kind = kindOf(file);
      if (!kind || canSendKind(can, kind)) return true;
      refused.add(kind);
      return false;
    });
    refused.forEach((kind) => toast.danger(t(RESTRICTED_KIND[kind])));
    const room = MAX_ATTACHMENTS - uploads.length;
    if (files.length > room) toast.warning(t("messages.tooManyFiles").replace("{count}", String(MAX_ATTACHMENTS)));
    for (const file of files.slice(0, Math.max(0, room))) {
      const kind = kindOf(file);
      if (!kind) {
        toast.danger(t("messages.fileNotAllowed").replace("{name}", file.name));
        continue;
      }
      if (file.size > MAX_SIZE[kind]) {
        toast.danger(t("messages.fileTooLarge").replace("{name}", file.name).replace("{size}", String(MAX_SIZE[kind] >> 20)));
        continue;
      }
      const key = nextKey.current++;
      const preview = kind === "Image" ? URL.createObjectURL(file) : undefined;
      if (preview) previews.current.add(preview);
      setUploads((current) => [...current, { key, file, kind, progress: 0, preview }]);
      const form = new FormData();
      form.append("file", file);
      form.append("kind", kind);
      uploadProtected<ChatAttachmentDto>(store, "/api/Conversations/attachments", form, {
        onProgress: (sent) => setUploads((current) => current.map((u) => (u.key === key ? { ...u, progress: sent } : u))),
      })
        .then((uploaded) => setUploads((current) => current.map((u) => (u.key === key ? { ...u, uploaded, progress: 1 } : u))))
        .catch((failure) => {
          setUploads((current) => current.map((u) => (u.key === key ? { ...u, failed: true } : u)));
          toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
        });
    }
  }

  // Made again each render, so it always adds to the uploads as they are now.
  useImperativeHandle(ref, () => ({
    addFiles: (files) => {
      if (canWrite && !closed && can.send) addFiles(files);
    },
  }));

  const removeUpload = (key: number) => {
    release(uploads.filter((u) => u.key === key));
    setUploads((current) => current.filter((u) => u.key !== key));
  };
  const uploading = uploads.some((u) => !u.uploaded && !u.failed);
  const ready = uploads.filter((u) => u.uploaded);

  // Without text, the field is closed (the draft kept for when it opens again); an edit may always change its text.
  const textAllowed = can.sendText || editing !== null;
  const text = textAllowed ? draft : "";
  // What holds the message up, said under the box: a web address where links are off (in an edit, one the message did
  // not have), or a file of a kind no longer allowed (the leader changed it while it was being written).
  const blockedKind = editing ? undefined : uploads.find((u) => !canSendKind(can, u.kind))?.kind;
  const hint = !can.sendLinks && (editing ? addedLinks(text, editing.content).length > 0 : LINK_PATTERN.test(text))
    ? "messages.restricted.links"
    : blockedKind ? RESTRICTED_KIND[blockedKind] : null;
  const accept = KINDS.filter((kind) => canSendKind(can, kind)).flatMap((kind) => ACCEPT[kind]).join(",");

  // "@" at the start of a word, in a group, suggests whom to mention, as on Telegram (see mentionQuery): the list follows
  // what is typed after it while the box has the focus, until Esc closes it for that "@" (or the text was pasted).
  const mentionListId = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [active, setActive] = useState({ key: "", index: 0 });
  const pasted = useRef(false);
  // Where the caret goes once a change made here (a mention picked or taken out) is drawn.
  const nextCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });
  const mentionable = isGroup && textAllowed && mentions.length < MAX_MENTIONS;
  const query = mentionable && focused ? mentionQuery(text, caret, mentions) : null;
  const candidates = query && query.at !== dismissedAt
    ? mentionCandidates(query.query, { members, myId, canMentionAll: can.manage, mentions })
    : [];
  const suggesting = query !== null && candidates.length > 0;
  const listKey = query ? `${query.at}:${query.query}` : "";
  const activeIndex = active.key === listKey ? Math.min(active.index, candidates.length - 1) : 0;
  const optionId = (index: number) => `${mentionListId}-${index}`;
  useEffect(() => {
    if (suggesting) document.getElementById(`${mentionListId}-${activeIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [suggesting, mentionListId, activeIndex]);

  /** The text becomes `next` with the caret at `at`: the mentions follow the edit (those it touched are gone). */
  function changeText(next: string, at: number | null) {
    setBox({ text: next, mentions: shiftMentions(draft, next, mentions, at) });
    setCaret(at);
    const found = at === null ? null : mentionQuery(next, at, mentions);
    // A pasted "@..." opens no list; one typed again somewhere else does.
    if (pasted.current) setDismissedAt(found?.at ?? null);
    else if (found?.at !== dismissedAt) setDismissedAt(null);
    pasted.current = false;
    notifyTyping(next);
  }

  /** Puts the mention picked in place of "@what was typed", with a space after it, and the caret after that. */
  function pickMention(candidate: MentionCandidate) {
    if (!query || caret === null) return;
    const from = query.at;
    const to = caret;
    const written = candidateText(candidate);
    const rest = text.slice(to);
    const space = rest.startsWith(" ") ? "" : " ";
    const next = text.slice(0, from) + written + space + rest;
    if (next.length > MAX_MESSAGE_LENGTH) return;
    const delta = next.length - text.length;
    const kept = mentions
      .filter((m) => m.offset + m.length <= from || m.offset >= to)
      .map((m) => (m.offset >= to ? { ...m, offset: m.offset + delta } : m));
    const mention: ChatMentionDto = {
      userId: candidate.kind === "all" ? null : candidate.member.userId,
      offset: from,
      length: written.length,
    };
    const after = from + written.length + 1;
    setBox({ text: next, mentions: [...kept, mention].sort((a, b) => a.offset - b.offset) });
    setCaret(after);
    nextCaret.current = after;
    notifyTyping(next);
  }

  /** What the mention list does with a key: true when it took it. */
  function mentionKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!suggesting || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false;
    const count = candidates.length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      setActive({ key: listKey, index: (activeIndex + (event.key === "ArrowDown" ? 1 : count - 1)) % count });
    } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
      pickMention(candidates[activeIndex]);
    } else if (event.key === "Escape") {
      setDismissedAt(query.at);
    } else {
      return false;
    }
    event.preventDefault();
    return true;
  }

  /** Backspace just after a mention takes the whole mention out (a name is not left half deleted). */
  function deleteMention(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    const field = event.currentTarget;
    if (event.key !== "Backspace" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return false;
    if (field.selectionStart !== field.selectionEnd) return false;
    const mention = mentionEndingAt(mentions, field.selectionStart);
    if (!mention) return false;
    event.preventDefault();
    changeText(text.slice(0, mention.offset) + text.slice(mention.offset + mention.length), mention.offset);
    nextCaret.current = mention.offset;
    return true;
  }

  async function submit(like?: string) {
    // 👍 mentions nobody; a text its mentions (in a group), moved as its blanks are cut.
    const { content, mentions: mentioned } = like !== undefined ? { content: like, mentions: [] } : trimMentions(text, isGroup ? mentions : []);
    if (hint || (!editing && content && !can.sendText)) return;
    if (editing) {
      if (saving || (!content && editing.attachments.length === 0)) return;
      setSaving(true);
      try {
        await edit({ messageId: editing.id, editChatMessageCommand: { content, mentions: mentioned } }).unwrap();
        onCancelEdit();
      } catch (failure) {
        toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
      } finally {
        setSaving(false);
      }
      return;
    }
    // Files still uploading hold the message up (it is sent with them); the box says so.
    if (uploading || (!content && ready.length === 0)) return;
    const message = sendMessage(dispatch, {
      conversationId,
      senderId: myId ?? null,
      content,
      replyTo,
      attachments: ready.map((u) => u.uploaded!),
      mentions: mentioned,
    });
    release(uploads);
    setUploads([]);
    if (textAllowed) {
      setBox(EMPTY_BOX);
      pendingSave.current = null;
      if (myId !== undefined) saveDraft(myId, conversationId, "");
      // The box empties without a keystroke: the others stop seeing "typing", and typing again is told at once.
      notifyTyping("");
    }
    onCancelReply();
    onSent(message);
    input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionKey(event) || deleteMention(event)) return;
    // Not while an input method (Vietnamese Telex, for one) is still composing a letter.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    } else if (
      event.key === "ArrowUp" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing &&
      draft === "" && uploads.length === 0 && !editing && onEditLast?.()
    ) {
      event.preventDefault();
    } else if (event.key === "Escape") {
      if (editing) onCancelEdit();
      else if (replyTo) onCancelReply();
    }
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    // Pasted text is plain text: it never makes a mention, nor opens the list.
    if (files.length === 0) {
      pasted.current = true;
      return;
    }
    event.preventDefault();
    addFiles(files);
  }

  if (closed === "dissolved" || (!can.send && !editing)) {
    return (
      <p role="status" data-testid="composer-notice" className="border-t border-separator p-3 text-center text-sm text-muted">
        {t(closed === "dissolved" ? "messages.composer.dissolved" : "messages.composer.restricted")}
      </p>
    );
  }
  if (!canWrite) return <p className="border-t border-separator p-3 text-center text-sm text-muted">{t("messages.cannotReply")}</p>;

  const empty = text.trim() === "" && uploads.length === 0;

  return (
    // Files dropped anywhere on the thread (this box included) come in through the handle above.
    <div className="border-t border-separator">
      {(replyTo || editing) && (
        <div className="flex items-start gap-2 px-3 pt-2 text-xs">
          {editing ? <Pencil className="mt-0.5 size-3.5 shrink-0 text-muted" /> : <ArrowUturnCcwLeft className="mt-0.5 size-3.5 shrink-0 text-muted" />}
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {editing ? t("messages.editing") : t("messages.replyingTo").replace("{name}", memberName(replyTo!.senderId, members, myId, t))}
            </p>
            {replyTo && (
              <p className="truncate text-muted">{replyTo.content || attachmentsLabel(replyTo.attachments.map((a) => a.kind), t)}</p>
            )}
          </div>
          <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.cancel")} className="size-6 min-w-6" onPress={editing ? onCancelEdit : onCancelReply}>
            <Xmark className="size-3.5" />
          </Button>
        </div>
      )}

      {uploads.length > 0 && (
        <ul className="flex gap-2 overflow-x-auto px-3 pt-2">
          {uploads.map((upload) => (
            <li key={upload.key} className="relative shrink-0">
              {upload.preview ? (
                // eslint-disable-next-line @next/next/no-img-element -- a local preview (object URL) of the picked file
                <img src={upload.preview} alt={upload.file.name} className="size-16 rounded-lg object-cover" />
              ) : (
                <span className="flex h-16 w-40 items-center gap-2 rounded-lg bg-default px-2">
                  <FileFormatIcon fileName={upload.file.name} />
                  <span className="line-clamp-2 text-xs">{upload.file.name}</span>
                </span>
              )}
              {!upload.uploaded && !upload.failed && (
                <span className="absolute inset-x-1 bottom-1 h-1 overflow-hidden rounded-full bg-black/30">
                  <span className="block h-full bg-accent" style={{ width: `${Math.round(upload.progress * 100)}%` }} />
                </span>
              )}
              {upload.failed && <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-danger/40 text-xs text-white">{t("messages.uploadFailed")}</span>}
              <button
                type="button"
                aria-label={t("messages.removeFile").replace("{name}", upload.file.name)}
                onClick={() => removeUpload(upload.key)}
                className="absolute -end-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-foreground text-background"
              >
                <Xmark className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex items-end gap-1 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!editing && accept && (
          <>
            <input ref={picker} type="file" multiple accept={accept} hidden onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }} />
            <Tooltip delay={400}>
              <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.attach")} onPress={() => picker.current?.click()}>
                <Paperclip className="size-4" />
              </Button>
              <Tooltip.Content>{t("messages.attach")}</Tooltip.Content>
            </Tooltip>
          </>
        )}
        {!editing && can.sendPolls && (
          <>
            <Tooltip delay={400}>
              <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.poll.create")} onPress={() => setPollOpen(true)}>
                <ChartColumn className="size-4" />
              </Button>
              <Tooltip.Content>{t("messages.poll.create")}</Tooltip.Content>
            </Tooltip>
            <CreatePollDialog conversationId={conversationId} isOpen={pollOpen} onClose={() => setPollOpen(false)} onCreated={onSent} />
          </>
        )}
        <div className={`relative flex min-w-0 flex-1 items-end rounded-2xl bg-default ${textAllowed ? "" : "opacity-60"}`}>
          {suggesting && (
            <div
              id={mentionListId}
              role="listbox"
              aria-label={t("messages.mention.list")}
              className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-64 overflow-y-auto rounded-xl border border-border bg-overlay p-1 text-foreground shadow-overlay"
            >
              {candidates.map((candidate, index) => (
                <div
                  key={candidate.kind === "all" ? "all" : candidate.member.userId}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === activeIndex}
                  // The box keeps the focus (and the caret its place).
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => {
                    if (index !== activeIndex) setActive({ key: listKey, index });
                  }}
                  onClick={() => pickMention(candidate)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 aria-selected:bg-default"
                >
                  {candidate.kind === "all" ? (
                    <>
                      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
                        <Persons className="size-4" />
                      </span>
                      <span className="min-w-0 truncate text-sm">
                        <span className="font-medium">@all</span>
                        <span className="text-muted"> — {t("messages.mention.all")}</span>
                      </span>
                    </>
                  ) : (
                    <>
                      <UserAvatar fullName={candidate.member.fullName} avatarUrl={candidate.member.avatarUrl} size="sm" className="shrink-0" />
                      <span className="min-w-0 truncate text-sm font-medium">{candidate.member.fullName}</span>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={input}
            value={text}
            disabled={!textAllowed}
            onChange={(event) => changeText(event.target.value, event.target.selectionStart)}
            onSelect={(event) => {
              const field = event.currentTarget;
              setCaret(field.selectionStart === field.selectionEnd ? field.selectionStart : null);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            aria-autocomplete={isGroup ? "list" : undefined}
            aria-controls={suggesting ? mentionListId : undefined}
            aria-activedescendant={suggesting ? optionId(activeIndex) : undefined}
            rows={1}
            maxLength={MAX_MESSAGE_LENGTH}
            aria-label={t("messages.placeholder")}
            aria-invalid={hint === "messages.restricted.links" || undefined}
            aria-describedby={hint ? hintId : undefined}
            placeholder={textAllowed ? t("messages.placeholder") : t("messages.restricted.text")}
            className="max-h-36 min-h-9 flex-1 resize-none bg-transparent px-3.5 py-2 text-sm text-foreground outline-none [field-sizing:content] placeholder:text-muted disabled:cursor-not-allowed"
          />
          {textAllowed && (
            <EmojiPopover
              placement="top end"
              onPick={(emoji) => {
                const field = input.current;
                const start = field?.selectionStart ?? draft.length;
                const end = field?.selectionEnd ?? draft.length;
                changeText(draft.slice(0, start) + emoji + draft.slice(end), start + emoji.length);
                requestAnimationFrame(() => {
                  field?.focus();
                  field?.setSelectionRange(start + emoji.length, start + emoji.length);
                });
              }}
              trigger={
                <Button isIconOnly size="sm" variant="ghost" aria-label={t("posts.emoji.insert")} className="mb-0.5 me-0.5">
                  <FaceSmile className="size-4" />
                </Button>
              }
            />
          )}
        </div>
        {/* 👍 is a text: only where text can be sent. */}
        {empty && !editing && can.sendText ? (
          <Button isIconOnly variant="ghost" aria-label={t("messages.sendLike")} onPress={() => void submit(LIKE)} className="text-xl">
            {LIKE}
          </Button>
        ) : (
          <Button
            type="submit"
            isIconOnly
            aria-label={editing ? t("messages.saveEdit") : t("messages.send")}
            isDisabled={saving || uploading || hint !== null || (empty && !editing)}
          >
            <PaperPlane className="size-4" />
          </Button>
        )}
      </form>
      {hint && (
        <p id={hintId} data-testid="composer-hint" aria-live="polite" className="-mt-1 px-4 pb-2 text-xs text-danger">
          {t(hint)}
        </p>
      )}
    </div>
  );
}
