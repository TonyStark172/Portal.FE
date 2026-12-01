import "@/app/globals.css";
import { Toast } from "@heroui/react";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import {
  portalApi,
  type ChatMessageDto,
  type ConversationDto,
  type ConversationMemberDto,
  type ConversationRole,
  type SharedChatContentCountsDto,
} from "@/shared/api/generated/portalApi";
import { ALL_ALLOWED } from "../lib/groupRoles";
import { InfoPanel, PinnedPanel } from "./ConversationSidePanels";

afterEach(() => vi.restoreAllMocks());

const member = (userId: number, fullName: string, role: ConversationRole = "Member", isActive = true): ConversationMemberDto =>
  ({ userId, fullName, avatarUrl: null, isActive, lastReadMessageId: 0, role, lastActiveAt: null, onlineUntil: null, lastSeenApprox: null });

/** Members may send anything and react, but not add people, pin or change the group's name and photo. */
const RESTRICTED = { ...ALL_ALLOWED, addMembers: false, pinMessages: false, changeInfo: false };

const group = (myRole: ConversationRole, members: ConversationMemberDto[], extra: Partial<ConversationDto> = {}): ConversationDto => ({
  id: 7,
  isGroup: true,
  name: "Dự án",
  members,
  lastMessage: null,
  unreadCount: 0,
  lastReadMessageId: 0,
  lastMessageAt: null,
  unreadReactionCount: 0,
  unreadReactionMessageIds: [],
  unreadMentionCount: 0,
  unreadMentionMessageIds: [],
  newMembersSeeHistory: true,
  isMuted: false,
  myRole,
  photoUrl: null,
  memberPermissions: RESTRICTED,
  dissolvedAt: null,
  autoDeleteSeconds: 0,
  ...extra,
});

type Sent = { method: string; path: string; body: unknown };

/** What the counts of what was shared say; null: they are not answered (as before there were counts). */
let sharedCounts: SharedChatContentCountsDto | null = null;
afterEach(() => {
  sharedCounts = null;
});

/**
 * Shows the panel of `conversation`; returns the requests it makes (each answered with success) and what it called. The
 * counts of what was shared are answered from `sharedCounts`, and the reader's own profile (for their row among the
 * members) with a face-less one; neither is listed.
 */
async function showInfo(conversation: ConversationDto) {
  const sent: Sent[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const request = input as Request;
    if (new URL(request.url).pathname.endsWith(`/api/Conversations/${conversation.id}/shared/counts`))
      return sharedCounts ? Response.json(sharedCounts) : new Response(null, { status: 404 });
    if (request.method === "GET" && new URL(request.url).pathname.endsWith("/api/Profiles/me")) return Response.json({ avatarUrl: null });
    const text = await request.clone().text();
    sent.push({ method: request.method, path: new URL(request.url).pathname.replace(/^.*(?=\/api\/)/, ""), body: text ? JSON.parse(text) : undefined });
    return new Response(null, { status: 204 });
  });
  const onLeft = vi.fn();
  const onOpenPanel = vi.fn();
  const store = makeStore();
  await render(
    <Provider store={store}>
      <Toast.Provider />
      <InfoPanel conversation={conversation} myId={1} onOpenPanel={onOpenPanel} onLeft={onLeft} onClose={() => {}} />
    </Provider>,
  );
  await expect.element(page.getByRole("heading", { name: "Thông tin" })).toBeVisible();
  return { sent, onLeft, onOpenPanel, store };
}

const menuOf = (name: string) => page.getByRole("button", { name: `Tuỳ chọn cho ${name}` });
const menuItems = () => page.getByRole("menuitem").all().map((item) => item.element().textContent);

describe("the members of a group", () => {
  test("are listed leader first, then the deputies and the members, each by name, with the leader and deputies marked", async () => {
    await showInfo(group("Member", [member(2, "An Bùi"), member(3, "Lê Bình", "Deputy"), member(4, "Võ Cường", "Leader"), member(5, "Đỗ Dung", "Deputy")]));
    const rows = page.getByRole("list", { name: "Thành viên" }).getByRole("listitem").all().map((row) => row.element().textContent);
    expect(rows).toEqual([
      // The reader's own row: their face (initial), "Bạn" and that they are active.
      expect.stringMatching(/^.Bạn(Trưởng nhóm|Phó nhóm)?Đang hoạt động$/),
      expect.stringContaining("Võ CườngTrưởng nhóm"),
      expect.stringContaining("Đỗ DungPhó nhóm"),
      expect.stringContaining("Lê BìnhPhó nhóm"),
      expect.stringContaining("An Bùi"),
    ]);
    expect(rows[4]).not.toMatch(/nhóm/);
  });

  test("offer a member nothing to do to the others, nor to rename the group or add people unless the leader allows it", async () => {
    await showInfo(group("Member", [member(2, "An Bùi"), member(4, "Võ Cường", "Leader")]));
    expect(menuOf("An Bùi").query()).toBeNull();
    expect(menuOf("Võ Cường").query()).toBeNull();
    expect(page.getByRole("button", { name: "Đổi tên nhóm" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Thêm người" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Ảnh nhóm" }).query()).toBeNull();
    expect(page.getByRole("button", { name: /Quyền của thành viên/ }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Giải tán nhóm" }).query()).toBeNull();
  });

  test("offer a member renaming, changing the photo and adding people when the leader allows it", async () => {
    await showInfo(group("Member", [member(4, "Võ Cường", "Leader")], { memberPermissions: ALL_ALLOWED }));
    await expect.element(page.getByRole("button", { name: "Đổi tên nhóm" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Ảnh nhóm" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Thêm người" })).toBeVisible();
    expect(page.getByRole("button", { name: /Quyền của thành viên/ }).query()).toBeNull();
  });

  test("let a deputy remove members, and only members", async () => {
    await showInfo(group("Deputy", [member(2, "An Bùi"), member(3, "Lê Bình", "Deputy"), member(4, "Võ Cường", "Leader")]));
    await expect.element(page.getByRole("button", { name: "Đổi tên nhóm" })).toBeVisible();
    expect(menuOf("Lê Bình").query()).toBeNull();
    expect(menuOf("Võ Cường").query()).toBeNull();
    await menuOf("An Bùi").click();
    await expect.element(page.getByRole("menuitem", { name: "Xoá khỏi nhóm" })).toBeVisible();
    expect(menuItems()).toEqual(["Xoá khỏi nhóm"]);
    expect(page.getByRole("button", { name: /Quyền của thành viên/ }).query()).toBeNull();
  });

  test("let the leader appoint a member as deputy", async () => {
    const { sent } = await showInfo(group("Leader", [member(2, "An Bùi"), member(3, "Lê Bình", "Deputy")]));
    await menuOf("An Bùi").click();
    await expect.element(page.getByRole("menuitem", { name: "Bổ nhiệm làm phó nhóm" })).toBeVisible();
    expect(menuItems()).toEqual(["Bổ nhiệm làm phó nhóm", "Chuyển quyền trưởng nhóm", "Xoá khỏi nhóm"]);
    await page.getByRole("menuitem", { name: "Bổ nhiệm làm phó nhóm" }).click();
    await expect.poll(() => sent.find((r) => r.method === "PUT")).toEqual({ method: "PUT", path: "/api/Conversations/7/members/2/role", body: { role: "Deputy" } });
  });

  test("let the leader dismiss a deputy", async () => {
    const { sent } = await showInfo(group("Leader", [member(3, "Lê Bình", "Deputy")]));
    await menuOf("Lê Bình").click();
    await expect.element(page.getByRole("menuitem", { name: "Bãi nhiệm phó nhóm" })).toBeVisible();
    expect(menuItems()).toEqual(["Bãi nhiệm phó nhóm", "Chuyển quyền trưởng nhóm", "Xoá khỏi nhóm"]);
    await page.getByRole("menuitem", { name: "Bãi nhiệm phó nhóm" }).click();
    await expect.poll(() => sent.find((r) => r.method === "PUT")).toEqual({ method: "PUT", path: "/api/Conversations/7/members/3/role", body: { role: "Member" } });
  });

  test("cannot get another deputy once there are ten, saying why", async () => {
    const deputies = Array.from({ length: 10 }, (_, i) => member(10 + i, `Phó ${i}`, "Deputy"));
    await showInfo(group("Leader", [member(2, "An Bùi"), ...deputies]));
    await menuOf("An Bùi").click();
    const appoint = page.getByRole("menuitem", { name: /Bổ nhiệm làm phó nhóm/ });
    await expect.element(appoint).toHaveAttribute("aria-disabled", "true");
    await expect.element(appoint).toHaveTextContent("Nhóm đã có đủ 10 phó nhóm");
  });

  test("who has left the company can be neither appointed nor handed the group", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi", "Member", false)]));
    await menuOf("An Bùi").click();
    await expect.element(page.getByRole("menuitem", { name: /Bổ nhiệm làm phó nhóm/ })).toHaveAttribute("aria-disabled", "true");
    await expect.element(page.getByRole("menuitem", { name: /Chuyển quyền trưởng nhóm/ })).toHaveAttribute("aria-disabled", "true");
    await expect.element(page.getByRole("menuitem", { name: /Bổ nhiệm làm phó nhóm/ })).toHaveTextContent("Nhân viên đã nghỉ việc");
    await expect.element(page.getByRole("menuitem", { name: "Xoá khỏi nhóm" })).not.toHaveAttribute("aria-disabled", "true");
  });

  test("hand the group over after the leader confirms becoming a member", async () => {
    const { sent } = await showInfo(group("Leader", [member(3, "Lê Bình", "Deputy")]));
    await menuOf("Lê Bình").click();
    await page.getByRole("menuitem", { name: "Chuyển quyền trưởng nhóm" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("Lê Bình sẽ trở thành trưởng nhóm. Bạn sẽ trở thành thành viên");
    expect(sent).toEqual([]);
    await dialog.getByRole("button", { name: "Chuyển quyền" }).click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: "/api/Conversations/7/leadership", body: { userId: 3 } }]);
  });
});

describe("leaving a group", () => {
  test("is asked about, then done, for a member", async () => {
    const { sent, onLeft } = await showInfo(group("Member", [member(4, "Võ Cường", "Leader")]));
    await page.getByRole("button", { name: "Rời nhóm" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Rời nhóm" }).click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: "/api/Conversations/7/leave", body: {} }]);
    expect(onLeft).toHaveBeenCalled();
  });

  test("asks the leader to choose the new leader from those still with the company, deputies first, and names them", async () => {
    const { sent, onLeft } = await showInfo(
      group("Leader", [member(2, "An Bùi"), member(3, "Lê Bình", "Deputy"), member(5, "Chu Hà", "Member", false), member(6, "Bạch Mai")]),
    );
    await page.getByRole("button", { name: "Rời nhóm" }).click();
    const dialog = page.getByRole("dialog", { name: "Chọn trưởng nhóm mới" });
    await expect.element(dialog).toBeVisible();
    const leave = dialog.getByRole("button", { name: "Chuyển quyền và rời nhóm" });
    await expect.element(leave).toBeDisabled();
    expect(dialog.getByRole("radio").all().map((radio) => radio.element().closest("label")?.textContent)).toEqual([
      expect.stringContaining("Lê Bình"),
      expect.stringContaining("An Bùi"),
      expect.stringContaining("Bạch Mai"),
    ]);

    await dialog.getByRole("searchbox", { name: "Tìm thành viên" }).fill("mai");
    await expect.element(dialog.getByRole("radio", { name: "An Bùi" })).not.toBeInTheDocument();
    await dialog.getByText("Bạch Mai").click();
    await expect.element(dialog.getByRole("radio", { name: "Bạch Mai" })).toBeChecked();
    await leave.click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: "/api/Conversations/7/leave", body: { newLeaderId: 6 } }]);
    expect(onLeft).toHaveBeenCalled();
  });

  test("tells the last one in the group that leaving dissolves it", async () => {
    const { sent } = await showInfo(group("Leader", []));
    await page.getByRole("button", { name: "Rời nhóm" }).click();
    const dialog = page.getByRole("dialog", { name: "Rời nhóm" });
    await expect.element(dialog).toHaveTextContent("Rời nhóm sẽ giải tán nhóm");
    await dialog.getByRole("button", { name: "Rời nhóm" }).click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: "/api/Conversations/7/leave", body: {} }]);
  });
});

const ALL_FIELDS = Object.keys(ALL_ALLOWED).sort();

/** Opens the leader's checklist of what members may do. */
async function openPermissions() {
  await page.getByRole("button", { name: /Quyền của thành viên/ }).click();
  await expect.element(page.getByRole("heading", { name: "Quyền của thành viên" })).toBeVisible();
}

describe("what members may do", () => {
  test("is the leader's to see, summed up in the details, and opens in the panel with a way back", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")]));
    await expect.element(page.getByRole("button", { name: /Quyền của thành viên/ })).toHaveTextContent("7/10");
    await openPermissions();
    await expect.element(page.getByText("Thành viên trong nhóm được làm gì?")).toBeVisible();
    await expect.element(page.getByText("Trưởng nhóm và phó nhóm không bị giới hạn")).toBeVisible();
    await expect.element(page.getByRole("checkbox", { name: "Gửi tin nhắn" })).toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Gửi nội dung" })).toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Thả cảm xúc" })).toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Thêm thành viên" })).not.toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Ghim tin nhắn" })).not.toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Đổi thông tin nhóm (tên và ảnh)" })).not.toBeChecked();

    await page.getByRole("button", { name: "Quay lại thông tin cuộc trò chuyện" }).click();
    await expect.element(page.getByRole("heading", { name: "Thông tin cuộc trò chuyện" })).toBeVisible();
  });

  test("is not a deputy's to set", async () => {
    await showInfo(group("Deputy", [member(4, "Võ Cường", "Leader")]));
    expect(page.getByRole("button", { name: /Quyền của thành viên/ }).query()).toBeNull();
  });

  test("is saved a box at a time, each request carrying all ten as they are", async () => {
    const { sent } = await showInfo(group("Leader", [member(2, "An Bùi")]));
    await openPermissions();
    await page.getByText("Ghim tin nhắn").click();
    await expect.element(page.getByRole("checkbox", { name: "Ghim tin nhắn" })).toBeChecked();
    await expect.poll(() => sent).toEqual([{
      method: "PUT",
      path: "/api/Conversations/7/permissions",
      body: { ...RESTRICTED, pinMessages: true },
    }]);
    expect(Object.keys(sent[0].body as object).sort()).toEqual(ALL_FIELDS);

    await page.getByText("Gửi tin nhắn").click();
    await expect.poll(() => sent[1]?.body).toEqual({ ...RESTRICTED, pinMessages: true, sendMessages: false });

    await page.getByRole("button", { name: "Quay lại thông tin cuộc trò chuyện" }).click();
    await expect.element(page.getByRole("button", { name: /Quyền của thành viên/ })).toHaveTextContent("7/10");
  });

  test("lets each kind of content be chosen, the box over them ticking all five, or half-ticked when only some are", async () => {
    const { sent } = await showInfo(group("Leader", [member(2, "An Bùi")], {
      memberPermissions: { ...RESTRICTED, sendVideos: false, sendPolls: false },
    }));
    await openPermissions();
    const media = page.getByRole("checkbox", { name: "Gửi nội dung" });
    await expect.element(media).toBePartiallyChecked();
    const kinds = page.getByRole("button", { name: /Chọn từng loại nội dung/ });
    await expect.element(kinds).toHaveTextContent("3/5");
    expect(page.getByRole("checkbox", { name: "Ảnh", exact: true }).query()).toBeNull();
    await kinds.click();
    await expect.element(page.getByRole("checkbox", { name: "Ảnh", exact: true })).toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Video", exact: true })).not.toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Tệp", exact: true })).toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Liên kết", exact: true })).toBeChecked();
    await expect.element(page.getByRole("checkbox", { name: "Bình chọn", exact: true })).not.toBeChecked();

    await page.getByText("Gửi nội dung").click();
    await expect.element(media).toBeChecked();
    for (const name of ["Ảnh", "Video", "Tệp", "Liên kết", "Bình chọn"]) await expect.element(page.getByRole("checkbox", { name, exact: true })).toBeChecked();
    await expect.poll(() => sent).toEqual([{ method: "PUT", path: "/api/Conversations/7/permissions", body: RESTRICTED }]);

    await page.getByText("Gửi nội dung").click();
    await expect.element(media).not.toBeChecked();
    await expect.element(kinds).toHaveTextContent("0/5");
    await expect.poll(() => sent[1]?.body).toEqual({
      ...RESTRICTED, sendPhotos: false, sendVideos: false, sendFiles: false, sendLinks: false, sendPolls: false,
    });

    await page.getByText("Liên kết").click();
    await expect.element(media).toBePartiallyChecked();
    await expect.poll(() => sent[2]?.body).toEqual({
      ...RESTRICTED, sendPhotos: false, sendVideos: false, sendFiles: false, sendLinks: true, sendPolls: false,
    });
  });

  test("goes back, saying why, when the server refuses", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")]));
    await openPermissions();
    vi.mocked(window.fetch).mockImplementation(async () => Response.json({ code: "forbidden", detail: "Chỉ trưởng nhóm được đổi quyền của thành viên." }, { status: 403 }));
    await page.getByText("Ghim tin nhắn").click();
    await expect.element(page.getByText("Chỉ trưởng nhóm được đổi quyền của thành viên.")).toBeVisible();
    await expect.element(page.getByRole("checkbox", { name: "Ghim tin nhắn" })).not.toBeChecked();
  });
});

describe("chat history for new members", () => {
  const radio = (name: string) => page.getByRole("radio", { name, exact: true });

  test("is the leader's to set, under what members may do, visible to new members until changed", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")]));
    await openPermissions();
    await expect.element(page.getByText("Lịch sử trò chuyện cho thành viên mới")).toBeVisible();
    await expect.element(radio("Hiện")).toBeChecked();
    await expect.element(radio("Ẩn")).not.toBeChecked();
    await expect.element(page.getByText("Thành viên mới xem được toàn bộ tin nhắn cũ")).toBeVisible();
    await expect.element(page.getByText("Thành viên mới chỉ thấy tin nhắn từ lúc được thêm vào")).toBeVisible();
    await expect.element(page.getByText("Chỉ áp dụng cho người được thêm sau khi đổi.")).toBeVisible();
  });

  test("shows what the group has when it hides the history", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")], { newMembersSeeHistory: false }));
    await openPermissions();
    await expect.element(radio("Ẩn")).toBeChecked();
  });

  test("is saved the moment it is chosen", async () => {
    const { sent } = await showInfo(group("Leader", [member(2, "An Bùi")]));
    await openPermissions();
    await page.getByText("Ẩn", { exact: true }).click();
    await expect.element(radio("Ẩn")).toBeChecked();
    await expect.poll(() => sent).toEqual([{ method: "PUT", path: "/api/Conversations/7/history-visibility", body: { newMembersSeeHistory: false } }]);

    await page.getByText("Hiện", { exact: true }).click();
    await expect.element(radio("Hiện")).toBeChecked();
    await expect.poll(() => sent[1]?.body).toEqual({ newMembersSeeHistory: true });
  });

  test("goes back, saying why, when the server refuses", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")]));
    await openPermissions();
    vi.mocked(window.fetch).mockImplementation(async () => Response.json({ code: "forbidden", detail: "Chỉ trưởng nhóm được đổi cài đặt này." }, { status: 403 }));
    await page.getByText("Ẩn", { exact: true }).click();
    await expect.element(page.getByText("Chỉ trưởng nhóm được đổi cài đặt này.")).toBeVisible();
    await expect.element(radio("Hiện")).toBeChecked();
    await expect.element(radio("Ẩn")).not.toBeChecked();
  });

  test("is not a deputy's to set", async () => {
    await showInfo(group("Deputy", [member(4, "Võ Cường", "Leader")], { newMembersSeeHistory: false }));
    expect(page.getByRole("radio").query()).toBeNull();
    expect(page.getByText("Lịch sử trò chuyện cho thành viên mới").query()).toBeNull();
  });

  test("is told to whoever adds people while the group hides it, and only then", async () => {
    await showInfo(group("Member", [member(4, "Võ Cường", "Leader")], { memberPermissions: ALL_ALLOWED, newMembersSeeHistory: false }));
    await page.getByRole("button", { name: "Thêm người" }).click();
    await expect.element(page.getByRole("dialog").getByText("Người được thêm chỉ thấy tin nhắn từ lúc vào nhóm.")).toBeVisible();
  });

  test("is not mentioned when adding people to a group that shows it", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")]));
    await page.getByRole("button", { name: "Thêm người" }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(page.getByText("Người được thêm chỉ thấy tin nhắn từ lúc vào nhóm.").query()).toBeNull();
  });
});

describe("the group's photo", () => {
  test("can be changed, not removed, while the group has none", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")]));
    await page.getByRole("button", { name: "Ảnh nhóm" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Đổi ảnh nhóm" })).toBeVisible();
    expect(menuItems()).toEqual(["Đổi ảnh nhóm"]);
  });

  test("is removed after the reader confirms", async () => {
    const { sent } = await showInfo(group("Member", [member(4, "Võ Cường", "Leader")], {
      memberPermissions: ALL_ALLOWED,
      photoUrl: "/api/Conversations/7/photo",
    }));
    await page.getByRole("button", { name: "Ảnh nhóm" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Xoá ảnh nhóm" })).toBeVisible();
    expect(menuItems()).toEqual(["Đổi ảnh nhóm", "Xoá ảnh nhóm"]);
    await page.getByRole("menuitem", { name: "Xoá ảnh nhóm" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("Xoá ảnh nhóm?");
    expect(sent).toEqual([]);
    await dialog.getByRole("button", { name: "Xoá ảnh" }).click();
    await expect.poll(() => sent).toEqual([{ method: "DELETE", path: "/api/Conversations/7/photo", body: undefined }]);
    await expect.element(page.getByText("Đã xoá ảnh nhóm")).toBeVisible();
  });
});

describe("dissolving a group", () => {
  test("is the leader's, after saying it leaves only the history", async () => {
    const { sent } = await showInfo(group("Leader", [member(2, "An Bùi")]));
    await page.getByRole("button", { name: "Giải tán nhóm" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("lịch sử trò chuyện");
    await dialog.getByRole("button", { name: "Giải tán" }).click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: "/api/Conversations/7/dissolve", body: undefined }]);
  });

  test("leaves a group that says so and offers no managing, only muting, deleting one's copy and leaving", async () => {
    const { sent } = await showInfo(
      group("Leader", [member(2, "An Bùi"), member(3, "Lê Bình", "Deputy")], { dissolvedAt: "2026-11-27T08:00:00Z", memberPermissions: ALL_ALLOWED }),
    );
    await expect.element(page.getByText("Nhóm đã giải tán")).toBeVisible();
    expect(menuOf("An Bùi").query()).toBeNull();
    expect(menuOf("Lê Bình").query()).toBeNull();
    expect(page.getByRole("button", { name: /Quyền của thành viên/ }).query()).toBeNull();
    for (const name of ["Đổi tên nhóm", "Ảnh nhóm", "Thêm người", "Giải tán nhóm"]) expect(page.getByRole("button", { name }).query()).toBeNull();
    await expect.element(page.getByRole("button", { name: "Tắt thông báo" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Xoá cuộc trò chuyện" })).toBeVisible();

    // Leaving needs no new leader any more.
    await page.getByRole("button", { name: "Rời nhóm" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Rời nhóm" }).click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: "/api/Conversations/7/leave", body: {} }]);
  });
});

/** A pinned message of the group (id), written by An Bùi. */
const pinnedMessage = (id: number): ChatMessageDto => ({
  id,
  conversationId: 7,
  kind: "Text",
  senderId: 2,
  content: `Tin ghim ${id}`,
  sentAt: "2026-11-27T08:00:00Z",
  editedAt: null,
  isRecalled: false,
  recalledById: null,
  isForwarded: false,
  expiresAt: null,
  replyRemoved: false,
  pinnedAt: "2026-11-27T09:00:00Z",
  pinnedById: 2,
  replyTo: null,
  attachments: [],
  reactions: [],
  systemEvent: null,
  eventNames: [],
  poll: null,
  mentions: [],
  clientMessageId: null,
});

/** Shows the pinned panel of `conversation` with these pins; returns the changes it asks for and what it called. */
async function showPinned(conversation: ConversationDto, pins: number[]) {
  const sent: Sent[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const request = input as Request;
    const path = new URL(request.url).pathname.replace(/^.*(?=\/api\/)/, "");
    if (request.method === "GET" && path === "/api/Conversations/7/pinned") return Response.json(pins.map(pinnedMessage));
    sent.push({ method: request.method, path, body: undefined });
    if (request.method === "DELETE" && path === "/api/Conversations/7/pinned") pins.splice(0);
    return new Response(null, { status: 204 });
  });
  const onUnpinned = vi.fn();
  await render(
    <Provider store={makeStore()}>
      <Toast.Provider />
      <PinnedPanel conversation={conversation} myId={1} onJumpTo={() => {}} onUnpinned={onUnpinned} onClose={() => {}} />
    </Provider>,
  );
  await expect.element(page.getByRole("heading", { name: "Tin nhắn đã ghim" })).toBeVisible();
  return { sent, onUnpinned };
}

const unpinAll = () => page.getByRole("button", { name: "Bỏ ghim tất cả" });

describe("the pinned messages of a group", () => {
  test("are all unpinned at once by whoever may pin, after a question that counts them", async () => {
    const { sent, onUnpinned } = await showPinned(group("Deputy", [member(2, "An Bùi")]), [30, 20, 10]);
    await expect.element(page.getByText("Tin ghim 10")).toBeVisible();
    await unpinAll().click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toHaveTextContent("Bỏ ghim tất cả 3 tin nhắn?");
    expect(sent).toEqual([]);
    await dialog.getByRole("button", { name: "Bỏ ghim tất cả" }).click();
    await expect.poll(() => sent).toEqual([{ method: "DELETE", path: "/api/Conversations/7/pinned", body: undefined }]);
    await expect.element(page.getByText("Đã bỏ ghim tất cả tin nhắn.")).toBeVisible();
    await expect.element(page.getByText("Chưa có tin nhắn nào được ghim.")).toBeVisible();
    expect(page.getByText("Tin ghim 10").query()).toBeNull();
    expect(unpinAll().query()).toBeNull();
    expect(onUnpinned).toHaveBeenCalledWith(30, 20, 10);
  });

  test("offer unpinning all only with two pins or more", async () => {
    await showPinned(group("Leader", [member(2, "An Bùi")]), [30]);
    await expect.element(page.getByText("Tin ghim 30")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Bỏ ghim", exact: true })).toBeVisible();
    expect(unpinAll().query()).toBeNull();
  });

  test("cannot be unpinned by a member the leader does not let pin", async () => {
    await showPinned(group("Member", [member(4, "Võ Cường", "Leader")]), [30, 20]);
    await expect.element(page.getByText("Tin ghim 20")).toBeVisible();
    expect(unpinAll().query()).toBeNull();
    expect(page.getByRole("button", { name: "Bỏ ghim", exact: true }).query()).toBeNull();
  });
});

describe("what was shared, in the details", () => {
  const sharedRows = () =>
    page.getByRole("heading", { name: "File phương tiện, file và liên kết" }).element().parentElement!.querySelectorAll("button");
  const sharedNames = () => [...sharedRows()].map((row) => row.textContent);

  test("says how many of each kind, leaving out a kind with none, and opens the one pressed", async () => {
    sharedCounts = { media: 12, files: 0, links: 5 };
    const { onOpenPanel } = await showInfo(group("Member", [member(2, "An Bùi")]));
    await expect.element(page.getByRole("button", { name: "Ảnh/video 12", exact: true })).toBeVisible();
    expect(sharedNames()).toEqual(["Ảnh/video12", "Liên kết5"]);
    await page.getByRole("button", { name: "Liên kết 5", exact: true }).click();
    expect(onOpenPanel).toHaveBeenCalledWith("links");
  });

  test("are the three as before while the counts are not there", async () => {
    await showInfo(group("Member", [member(2, "An Bùi")]));
    await expect.element(page.getByRole("button", { name: "Ảnh/video" })).toBeVisible();
    expect(sharedNames()).toEqual(["Ảnh/video", "File", "Liên kết"]);
  });

  test("says so when nothing was shared at all", async () => {
    sharedCounts = { media: 0, files: 0, links: 0 };
    await showInfo(group("Member", [member(2, "An Bùi")]));
    await expect.element(page.getByText("Chưa có ảnh/video, file hay liên kết nào.")).toBeVisible();
    expect(sharedRows()).toHaveLength(0);
  });

  test("follow the counts read again with the conversation's details", async () => {
    sharedCounts = { media: 0, files: 3, links: 0 };
    const { store } = await showInfo(group("Member", [member(2, "An Bùi")]));
    await expect.element(page.getByRole("button", { name: "File 3", exact: true })).toBeVisible();
    sharedCounts = { media: 1, files: 4, links: 0 };
    store.dispatch(portalApi.util.invalidateTags(["Conversations"]));
    await expect.element(page.getByRole("button", { name: "File 4", exact: true })).toBeVisible();
    expect(sharedNames()).toEqual(["Ảnh/video1", "File4"]);
  });
});

describe("auto-delete, in the details", () => {
  const DAY = 86_400;
  const entry = () => page.getByRole("button", { name: /^Tự xoá tin nhắn/ });
  const radio = (name: string) => page.getByRole("radio", { name, exact: true });
  const direct = (extra: Partial<ConversationDto> = {}) =>
    group("Member", [member(2, "An Bùi")], { isGroup: false, name: null, memberPermissions: ALL_ALLOWED, ...extra });
  const autoDeletes = (sent: Sent[]) => sent.filter((request) => request.path === "/api/Conversations/7/auto-delete");

  test("is offered to either person of a direct conversation, saying it is off, and sends the time chosen", async () => {
    const { sent } = await showInfo(direct());
    await expect.element(entry()).toHaveTextContent("Tắt");
    await entry().click();
    await expect.element(page.getByRole("heading", { name: "Tự xoá tin nhắn" })).toBeVisible();
    await expect.element(radio("Tắt")).toBeChecked();
    for (const name of ["1 ngày", "1 tuần", "1 tháng", "Khác…"]) await expect.element(radio(name)).not.toBeChecked();
    await expect.element(page.getByText("Tin nhắn mới trong cuộc trò chuyện này sẽ tự xoá với mọi người sau khoảng thời gian đã chọn. Tin đã có không bị ảnh hưởng.")).toBeVisible();
    await page.getByText("1 tuần", { exact: true }).click();
    await expect.element(radio("1 tuần")).toBeChecked();
    await expect.poll(() => autoDeletes(sent)).toEqual([{ method: "PUT", path: "/api/Conversations/7/auto-delete", body: { seconds: 7 * DAY } }]);
    await expect.element(page.getByText("Tin nhắn mới sẽ tự xoá sau 1 tuần")).toBeVisible();
  });

  test("turns it off", async () => {
    const { sent } = await showInfo(direct({ autoDeleteSeconds: DAY }));
    await expect.element(entry()).toHaveTextContent("1 ngày");
    await entry().click();
    await expect.element(radio("1 ngày")).toBeChecked();
    await page.getByText("Tắt", { exact: true }).click();
    await expect.poll(() => autoDeletes(sent)).toEqual([{ method: "PUT", path: "/api/Conversations/7/auto-delete", body: { seconds: 0 } }]);
    await expect.element(page.getByText("Đã tắt tự xoá tin nhắn")).toBeVisible();
  });

  test("offers every other time the server takes under \"Khác…\"", async () => {
    const { sent } = await showInfo(direct());
    await entry().click();
    await page.getByText("Khác…", { exact: true }).click();
    await expect.element(radio("Khác…")).toBeChecked();
    expect(autoDeletes(sent)).toEqual([]);
    await page.getByRole("button", { name: /Thời gian khác/ }).click();
    const options = page.getByRole("option").elements().map((option) => option.textContent);
    expect(options).toEqual([
      "1 ngày", "2 ngày", "3 ngày", "4 ngày", "5 ngày", "6 ngày", "1 tuần", "2 tuần", "3 tuần",
      "1 tháng", "2 tháng", "3 tháng", "4 tháng", "5 tháng", "6 tháng", "1 năm",
    ]);
    await page.getByRole("option", { name: "2 tuần" }).click();
    await expect.poll(() => autoDeletes(sent)).toEqual([{ method: "PUT", path: "/api/Conversations/7/auto-delete", body: { seconds: 14 * DAY } }]);
  });

  test("shows a time set under \"Khác…\" there", async () => {
    await showInfo(direct({ autoDeleteSeconds: 90 * DAY }));
    await expect.element(entry()).toHaveTextContent("3 tháng");
    await entry().click();
    await expect.element(radio("Khác…")).toBeChecked();
    await expect.element(page.getByRole("button", { name: /Thời gian khác/ })).toHaveTextContent("3 tháng");
  });

  test("is offered in a group to the leader and deputies, and to members the leader lets change the group's info", async () => {
    await showInfo(group("Deputy", [member(4, "Võ Cường", "Leader")]));
    await expect.element(entry()).toBeVisible();
  });

  test("is shown, not offered, to a member who may not change the group's info, and only when it is on", async () => {
    await showInfo(group("Member", [member(4, "Võ Cường", "Leader")], { autoDeleteSeconds: 7 * DAY }));
    await expect.element(page.getByText("Tự xoá tin nhắn", { exact: true })).toBeVisible();
    await expect.element(page.getByText("1 tuần", { exact: true })).toBeVisible();
    expect(entry().query()).toBeNull();
    await expect.element(page.getByRole("img", { name: "Tự xoá sau 1 tuần" })).toBeVisible();
  });

  test("says nothing to a member who may not change it while it is off", async () => {
    await showInfo(group("Member", [member(4, "Võ Cường", "Leader")]));
    expect(page.getByText("Tự xoá tin nhắn", { exact: true }).query()).toBeNull();
    expect(page.getByRole("img", { name: /Tự xoá sau/ }).query()).toBeNull();
  });

  test("is neither offered nor shown in a dissolved group", async () => {
    await showInfo(group("Leader", [member(2, "An Bùi")], { dissolvedAt: "2026-11-27T08:00:00Z", autoDeleteSeconds: 7 * DAY }));
    expect(entry().query()).toBeNull();
    expect(page.getByText("Tự xoá tin nhắn", { exact: true }).query()).toBeNull();
  });
});
