import { Provider } from "react-redux";
import { afterEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { makeStore } from "@/core/store";
import type { ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { signedIn } from "@/shared/session/sessionSlice";
import { ConversationAvatar } from "./ConversationAvatar";

afterEach(() => vi.restoreAllMocks());

const member = (userId: number, fullName: string): ConversationMemberDto =>
  ({ userId, fullName, avatarUrl: `/api/Profiles/${userId}/avatar`, isActive: true, lastReadMessageId: 0, role: "Member", lastActiveAt: null, onlineUntil: null, lastSeenApprox: null });

/** Shows the avatar of a group to a signed-in reader; returns the images it asks for. */
async function showGroup(photoUrl: string | null) {
  const asked: string[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    asked.push(new URL(input instanceof Request ? input.url : String(input), location.href).pathname.replace(/^.*(?=\/api\/)/, ""));
    return new Response(new Blob([new Uint8Array([0])], { type: "image/png" }));
  });
  const store = makeStore();
  store.dispatch(signedIn({ accessToken: "token", accessTokenExpiresAt: "2099-01-01T00:00:00Z" }));
  await render(
    <Provider store={store}>
      <ConversationAvatar conversation={{ isGroup: true, name: "Dự án", members: [member(2, "An Bùi"), member(3, "Lê Bình")], photoUrl }} />
    </Provider>,
  );
  return asked;
}

test("a group with a photo shows the photo, not its members", async () => {
  const asked = await showGroup("/api/Conversations/7/photo");
  await expect.poll(() => asked).toEqual(["/api/Conversations/7/photo"]);
});

test("a group without a photo shows two of its members", async () => {
  const asked = await showGroup(null);
  await expect.poll(() => [...asked].sort()).toEqual(["/api/Profiles/2/avatar", "/api/Profiles/3/avatar"]);
});
