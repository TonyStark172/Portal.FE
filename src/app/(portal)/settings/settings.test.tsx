import "@/app/globals.css";
import { Toast, toast } from "@heroui/react";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import { portalApi, type PrivacySettingsDto, type UserDto } from "@/shared/api/generated/portalApi";
import { Permissions } from "@/shared/auth/permissions";
import { signedIn } from "@/shared/session/sessionSlice";
import SettingsPage from "./page";
afterEach(() => {
  vi.restoreAllMocks();
  // Toasts are kept outside the page: one left over would cover what the next test clicks.
  toast.clear();
});

function storeFor(permissions: string[]) {
  const store = makeStore();
  store.dispatch(signedIn({ accessToken: "token", accessTokenExpiresAt: "2099-01-01T00:00:00Z" }));
  void store.dispatch(portalApi.util.upsertQueryData("getCurrentUser", undefined, { user: { id: 1, fullName: "Quản trị" } as UserDto, permissions }));
  return store;
}

const DAY = 86_400;
const EVERYONE_OFF: PrivacySettingsDto = { lastSeenVisibility: "Everyone", defaultAutoDeleteSeconds: 0 };

/** The server's answers; returns the privacy settings sent, in order. `privacy` is what it holds (and keeps when saved). */
function mockSettings({ privacy = EVERYONE_OFF, refuse = false }: { privacy?: PrivacySettingsDto; refuse?: boolean } = {}) {
  const saved: PrivacySettingsDto[] = [];
  let held = privacy;
  vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), location.href), init);
    const url = request.url;
    if (url.includes("/api/Profiles/me/privacy")) {
      if (request.method === "PUT") {
        const body = (await request.clone().json()) as PrivacySettingsDto;
        saved.push(body);
        if (refuse) return Response.json({ status: 400, code: "validation_failed", detail: "Không lưu được." }, { status: 400 });
        held = body;
        return new Response(null, { status: 204 });
      }
      return Response.json(held);
    }
    if (url.includes("/api/Organization/work-week")) return Response.json({ days: [
      { day: "Sunday", start: null, end: null }, { day: "Monday", start: "08:00", end: "17:00" }, { day: "Tuesday", start: "08:00", end: "17:00" },
      { day: "Wednesday", start: "08:00", end: "17:00" }, { day: "Thursday", start: "08:00", end: "17:00" }, { day: "Friday", start: "08:00", end: "17:00" },
      { day: "Saturday", start: null, end: null },
    ] });
    if (url.includes("/api/MeetingKinds")) return Response.json([
      { id: 1, name: "Nội bộ", originalName: "Nội bộ", englishName: null, sortOrder: 1, isActive: true, isUsed: false },
    ]);
    return Response.json({});
  });
  return saved;
}

const showSettings = (permissions: string[] = []) =>
  render(<Provider store={storeFor(permissions)}><SettingsPage /><Toast.Provider /></Provider>);
const radio = (name: string) => page.getByRole("radio", { name, exact: true });

test("without the right to change the organization, only the personal privacy tab shows", async () => {
  mockSettings();
  const screen = await showSettings();
  await expect.element(screen.getByRole("tab", { name: "Quyền riêng tư" })).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("heading", { name: "Lần hoạt động cuối và trạng thái đang hoạt động" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Tự xoá tin nhắn" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Lịch họp" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("Chức năng đang được xây dựng.")).not.toBeInTheDocument();
});

test("with it, the privacy tab comes first, and the meetings tab holds the work week and the meeting kinds", async () => {
  mockSettings();
  const screen = await showSettings([Permissions.Organization.Update]);
  await expect.element(screen.getByRole("tab", { name: "Lịch họp" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Quyền riêng tư" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab").elements().map((tab) => tab.textContent)).toEqual(["Quyền riêng tư", "Lịch họp"]);
  await screen.getByRole("tab", { name: "Lịch họp" }).click();
  await expect.element(screen.getByRole("tab", { name: "Lịch họp" })).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("heading", { name: "Tuần làm việc" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Loại cuộc họp" })).toBeVisible();
  await expect.element(screen.getByRole("listitem", { name: "Nội bộ" })).toBeVisible();
});

describe("privacy", () => {
  test("hiding one's last seen sends it with the auto-delete default as it stands, and explains what that means", async () => {
    const saved = mockSettings({ privacy: { lastSeenVisibility: "Everyone", defaultAutoDeleteSeconds: 7 * DAY } });
    await showSettings();
    await expect.element(radio("Mọi người")).toBeChecked();
    await expect.element(page.getByText(/người khác chỉ thấy trạng thái xấp xỉ như “Hoạt động gần đây”/)).toBeVisible();
    await expect.element(page.getByText(/bạn cũng sẽ không thấy lần hoạt động cuối và trạng thái đang hoạt động của người khác/)).toBeVisible();

    await page.getByText("Không ai", { exact: true }).click();
    await expect.element(radio("Không ai")).toBeChecked();
    await expect.poll(() => saved).toEqual([{ lastSeenVisibility: "Nobody", defaultAutoDeleteSeconds: 7 * DAY }]);
    await expect.element(page.getByText("Đã ẩn lần hoạt động cuối của bạn")).toBeVisible();
  });

  test("the auto-delete default for new conversations is sent with the last seen setting as it stands", async () => {
    const saved = mockSettings({ privacy: { lastSeenVisibility: "Nobody", defaultAutoDeleteSeconds: 0 } });
    await showSettings();
    await expect.element(radio("Tắt")).toBeChecked();
    await expect.element(page.getByText(/^Áp dụng cho cuộc trò chuyện mới bạn tạo; cuộc trò chuyện hiện có không đổi\./)).toBeVisible();

    await page.getByText("1 ngày", { exact: true }).click();
    await expect.poll(() => saved).toEqual([{ lastSeenVisibility: "Nobody", defaultAutoDeleteSeconds: DAY }]);
    await expect.element(page.getByText("Cuộc trò chuyện mới bạn tạo sẽ tự xoá tin nhắn sau 1 ngày")).toBeVisible();

    await page.getByText("Tắt", { exact: true }).click();
    await expect.poll(() => saved.at(-1)).toEqual({ lastSeenVisibility: "Nobody", defaultAutoDeleteSeconds: 0 });
    await expect.element(page.getByText("Đã tắt tự xoá tin nhắn cho cuộc trò chuyện mới")).toBeVisible();
  });

  test("\"Khác…\" offers every other time the server takes, and sends the one picked", async () => {
    const saved = mockSettings();
    await showSettings();
    await page.getByText("Khác…", { exact: true }).click();
    await expect.element(radio("Khác…")).toBeChecked();
    expect(saved).toEqual([]);
    await page.getByRole("button", { name: /Thời gian khác/ }).click();
    expect(page.getByRole("option").elements().map((option) => option.textContent)).toEqual([
      "1 ngày", "2 ngày", "3 ngày", "4 ngày", "5 ngày", "6 ngày", "1 tuần", "2 tuần", "3 tuần",
      "1 tháng", "2 tháng", "3 tháng", "4 tháng", "5 tháng", "6 tháng", "1 năm",
    ]);
    await page.getByRole("option", { name: "3 tháng" }).click();
    await expect.poll(() => saved).toEqual([{ lastSeenVisibility: "Everyone", defaultAutoDeleteSeconds: 90 * DAY }]);
    await expect.element(page.getByRole("button", { name: /Thời gian khác/ })).toHaveTextContent("3 tháng");
  });

  test("a time set under \"Khác…\" before shows there", async () => {
    mockSettings({ privacy: { lastSeenVisibility: "Everyone", defaultAutoDeleteSeconds: 14 * DAY } });
    await showSettings();
    await expect.element(radio("Khác…")).toBeChecked();
    await expect.element(page.getByRole("button", { name: /Thời gian khác/ })).toHaveTextContent("2 tuần");
  });

  test("a change the server refuses goes back, saying why", async () => {
    mockSettings({ refuse: true });
    await showSettings();
    await page.getByText("Không ai", { exact: true }).click();
    await expect.element(page.getByText("Không lưu được.")).toBeVisible();
    await expect.element(radio("Mọi người")).toBeChecked();
  });
});
