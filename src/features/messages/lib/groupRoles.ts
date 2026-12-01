import type {
  ConversationDto,
  ConversationRole,
  GroupMemberPermissionsDto,
  PostFileKind,
} from "@/shared/api/generated/portalApi";

/**
 * A group's roles, as Zalo's: one leader (trưởng nhóm), up to MAX_DEPUTIES deputies (phó nhóm), and members. The leader
 * and the deputies manage the group and are never limited by what members may do; the leader alone appoints deputies,
 * hands the group over, sets what members may do (as Telegram's member permissions) and dissolves it. The server
 * decides; these only say what to offer.
 */

/** Deputies a group can have at most (the server's ConversationRules.MaxDeputies). */
export const MAX_DEPUTIES = 10;

/** The leader or a deputy. */
export const isManager = (role: ConversationRole | null | undefined) => role === "Leader" || role === "Deputy";

/** Leaders first, then deputies, then members: how lists of people in a group are ordered. */
export const roleRank = (role: ConversationRole) => (role === "Leader" ? 0 : role === "Deputy" ? 1 : 2);

/** A dissolved group is history only: nothing can be written to it any more. */
export const isDissolved = (conversation: Pick<ConversationDto, "dissolvedAt"> | null | undefined) =>
  !!conversation?.dissolvedAt;

/** What members may do in a new group, and in a direct conversation: everything. */
export const ALL_ALLOWED: GroupMemberPermissionsDto = {
  sendMessages: true,
  sendPhotos: true,
  sendVideos: true,
  sendFiles: true,
  sendLinks: true,
  sendPolls: true,
  sendReactions: true,
  addMembers: true,
  pinMessages: true,
  changeInfo: true,
};

/** The kinds of content under "Gửi nội dung", in the order the leader's checklist shows them. */
export const MEDIA_PERMISSIONS = ["sendPhotos", "sendVideos", "sendFiles", "sendLinks", "sendPolls"] as const;

/** Which permission an attachment of each kind needs. */
export const PERMISSION_FOR_KIND: Record<PostFileKind, keyof GroupMemberPermissionsDto> = {
  Image: "sendPhotos",
  Video: "sendVideos",
  Attachment: "sendFiles",
};

type GroupRules = Pick<ConversationDto, "isGroup" | "myRole" | "memberPermissions" | "dissolvedAt">;

/**
 * What the reader may do in a conversation: in a group, a manager everything, a member what the leader allows; in a
 * direct conversation everything but managing; in a dissolved group nothing.
 */
export function groupPermissions(conversation: GroupRules) {
  const open = !conversation.isGroup || !isDissolved(conversation);
  const manager = conversation.isGroup && isManager(conversation.myRole);
  const leader = conversation.isGroup && conversation.myRole === "Leader";
  const rules = conversation.isGroup ? conversation.memberPermissions ?? ALL_ALLOWED : ALL_ALLOWED;
  const may = (key: keyof GroupMemberPermissionsDto) => open && (manager || rules[key]);
  const can = {
    sendText: may("sendMessages"),
    sendPhotos: may("sendPhotos"),
    sendVideos: may("sendVideos"),
    sendFiles: may("sendFiles"),
    sendLinks: may("sendLinks"),
    sendPolls: may("sendPolls"),
    react: may("sendReactions"),
    addMembers: conversation.isGroup && may("addMembers"),
    pin: may("pinMessages"),
    /** Rename the group and change or remove its photo. */
    changeInfo: conversation.isGroup && may("changeInfo"),
    /** Appoint or dismiss deputies, hand the group over, set what members may do, dissolve it. */
    lead: open && leader,
    manage: open && manager,
  };
  return {
    ...can,
    /** Anything at all can be sent (a text, an attachment of some kind or a poll): else the composer is closed. */
    send: can.sendText || can.sendPhotos || can.sendVideos || can.sendFiles || can.sendPolls,
  };
}

export type GroupPermissions = ReturnType<typeof groupPermissions>;

/** Whether an attachment of `kind` may be sent. */
export const canSendKind = (can: GroupPermissions, kind: PostFileKind) =>
  kind === "Image" ? can.sendPhotos : kind === "Video" ? can.sendVideos : can.sendFiles;

/** A web address, as the server finds one in a message (http or https). */
export const LINK_PATTERN = /https?:\/\/\S/i;

/** Whether a message with this text and these attachments may be sent (or forwarded) as it is. */
export function canSendContent(can: GroupPermissions, content: string, kinds: PostFileKind[]) {
  if (content.trim() && !can.sendText) return false;
  if (LINK_PATTERN.test(content) && !can.sendLinks) return false;
  return kinds.every((kind) => canSendKind(can, kind));
}

/** Whether the reader (myRole) can remove someone with `role` from the group: the leader anyone else, a deputy members. */
export const canRemove = (myRole: ConversationRole, role: ConversationRole) =>
  role !== "Leader" && (myRole === "Leader" || (myRole === "Deputy" && role === "Member"));

/**
 * Whether the reader can recall a message: their own always (within the usual rules), someone else's as a moderator —
 * the leader anyone's, a deputy a member's.
 */
export const canRecallOthers = (myRole: ConversationRole | null | undefined, writerRole: ConversationRole | null | undefined) =>
  myRole === "Leader" || (myRole === "Deputy" && (writerRole ?? "Member") === "Member");
