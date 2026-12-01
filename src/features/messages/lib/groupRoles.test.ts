import { describe, expect, test } from "vitest";
import type { ConversationRole, GroupMemberPermissionsDto } from "@/shared/api/generated/portalApi";
import {
  ALL_ALLOWED,
  canRecallOthers,
  canRemove,
  canSendContent,
  canSendKind,
  groupPermissions,
  isManager,
  LINK_PATTERN,
  PERMISSION_FOR_KIND,
  roleRank,
} from "./groupRoles";

const NOTHING: GroupMemberPermissionsDto = Object.fromEntries(Object.keys(ALL_ALLOWED).map((key) => [key, false])) as GroupMemberPermissionsDto;

const group = (myRole: ConversationRole, memberPermissions: Partial<GroupMemberPermissionsDto> = {}, dissolvedAt: string | null = null) =>
  groupPermissions({ isGroup: true, myRole, memberPermissions: { ...ALL_ALLOWED, ...memberPermissions }, dissolvedAt });

describe("what the reader may do in a conversation", () => {
  test("a member does what the leader allows, one permission each", () => {
    const can = group("Member", { sendMessages: false, sendVideos: false, sendLinks: false, sendReactions: false, pinMessages: false, changeInfo: false });
    expect(can).toMatchObject({
      sendText: false, sendPhotos: true, sendVideos: false, sendFiles: true, sendLinks: false, sendPolls: true,
      react: false, addMembers: true, pin: false, changeInfo: false, lead: false, manage: false,
    });
  });

  test("a member may send something while any kind of content is allowed, nothing once none is", () => {
    expect(group("Member", { ...NOTHING }).send).toBe(false);
    expect(group("Member", { ...NOTHING, sendPolls: true }).send).toBe(true);
    expect(group("Member", { ...NOTHING, sendFiles: true }).send).toBe(true);
    expect(group("Member", { ...NOTHING, sendMessages: true }).send).toBe(true);
    // Links alone are no message: they ride on a text.
    expect(group("Member", { ...NOTHING, sendLinks: true }).send).toBe(false);
  });

  test("the leader and deputies are never limited; only the leader leads", () => {
    for (const role of ["Leader", "Deputy"] as const) {
      const can = group(role, NOTHING);
      expect(can).toMatchObject({ sendText: true, sendLinks: true, react: true, pin: true, addMembers: true, changeInfo: true, manage: true, send: true });
      expect(can.lead).toBe(role === "Leader");
    }
  });

  test("a direct conversation is never limited, and has nothing to manage", () => {
    const can = groupPermissions({ isGroup: false, myRole: "Member", memberPermissions: NOTHING, dissolvedAt: null });
    expect(can).toMatchObject({ sendText: true, sendPhotos: true, sendLinks: true, react: true, pin: true, send: true });
    expect(can).toMatchObject({ addMembers: false, changeInfo: false, lead: false, manage: false });
  });

  test("a dissolved group allows nothing, even to its leader", () => {
    const can = group("Leader", {}, "2026-11-24T08:00:00Z");
    expect(Object.values(can).every((allowed) => allowed === false)).toBe(true);
  });
});

describe("whether content may be sent", () => {
  const member = (over: Partial<GroupMemberPermissionsDto>) => group("Member", over);

  test("each kind of file needs its own permission", () => {
    expect(PERMISSION_FOR_KIND).toEqual({ Image: "sendPhotos", Video: "sendVideos", Attachment: "sendFiles" });
    const can = member({ sendVideos: false });
    expect(canSendKind(can, "Image")).toBe(true);
    expect(canSendKind(can, "Video")).toBe(false);
    expect(canSendKind(can, "Attachment")).toBe(true);
  });

  test("text needs sendMessages, a web address sendLinks, each file its kind's", () => {
    expect(canSendContent(member({}), "Xem https://a.example", ["Image", "Video", "Attachment"])).toBe(true);
    expect(canSendContent(member({ sendMessages: false }), "Chào", [])).toBe(false);
    // Files alone, with no text (or only spaces), do not need sendMessages.
    expect(canSendContent(member({ sendMessages: false }), "  ", ["Image"])).toBe(true);
    expect(canSendContent(member({ sendLinks: false }), "Xem http://a.example", [])).toBe(false);
    expect(canSendContent(member({ sendLinks: false }), "Không có liên kết", [])).toBe(true);
    expect(canSendContent(member({ sendFiles: false }), "", ["Image", "Attachment"])).toBe(false);
  });

  test("a web address is http or https followed by something", () => {
    expect(LINK_PATTERN.test("HTTPS://a")).toBe(true);
    expect(LINK_PATTERN.test("http:// a")).toBe(false);
    expect(LINK_PATTERN.test("ftp://a.example")).toBe(false);
    expect(LINK_PATTERN.test("www.example.com")).toBe(false);
  });
});

describe("roles", () => {
  test("the leader and deputies manage, and come first", () => {
    expect(isManager("Leader")).toBe(true);
    expect(isManager("Deputy")).toBe(true);
    expect(isManager("Member")).toBe(false);
    expect(isManager(null)).toBe(false);
    expect((["Member", "Leader", "Deputy"] as ConversationRole[]).sort((a, b) => roleRank(a) - roleRank(b))).toEqual(["Leader", "Deputy", "Member"]);
  });

  test("the leader removes and recalls anyone else's; a deputy only a member's", () => {
    expect(canRemove("Leader", "Deputy")).toBe(true);
    expect(canRemove("Deputy", "Member")).toBe(true);
    expect(canRemove("Deputy", "Deputy")).toBe(false);
    expect(canRemove("Member", "Member")).toBe(false);
    expect(canRemove("Leader", "Leader")).toBe(false);
    expect(canRecallOthers("Leader", "Deputy")).toBe(true);
    expect(canRecallOthers("Deputy", undefined)).toBe(true);
    expect(canRecallOthers("Deputy", "Leader")).toBe(false);
    expect(canRecallOthers("Member", "Member")).toBe(false);
  });
});
