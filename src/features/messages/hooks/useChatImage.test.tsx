import type { ReactNode } from "react";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render, renderHook } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import { signedIn } from "@/shared/session/sessionSlice";
import { clearImageCache } from "../lib/imageCache";
import { useChatImage, useSeen, type VisibilityLevel } from "./useChatImage";

afterEach(() => {
  clearImageCache();
  vi.restoreAllMocks();
});

/** A box at `top` px of the viewport (800 px high in the tests), with what useSeen says of it. */
function Box({ top }: { top: number }) {
  const [ref, seen, level] = useSeen<HTMLDivElement>();
  return (
    <div ref={ref} data-testid="box" data-seen={String(seen)} data-level={level} style={{ position: "fixed", top, left: 0, width: 50, height: 50 }} />
  );
}

describe("how near the screen an element is", () => {
  test("is told as far, near or on it, as it moves, while having been seen stays", async () => {
    const box = page.getByTestId("box");
    const view = await render(<Box top={2_000} />);
    await expect.element(box).toHaveAttribute("data-level", "0");
    await expect.element(box).toHaveAttribute("data-seen", "false");

    // Below the screen, within the 400 px margin.
    await view.rerender(<Box top={1_000} />);
    await expect.element(box).toHaveAttribute("data-level", "1");
    await expect.element(box).toHaveAttribute("data-seen", "true");

    await view.rerender(<Box top={100} />);
    await expect.element(box).toHaveAttribute("data-level", "2");

    await view.rerender(<Box top={3_000} />);
    await expect.element(box).toHaveAttribute("data-level", "0");
    await expect.element(box).toHaveAttribute("data-seen", "true");
  });
});

/** Answers image downloads only when the test says so; records the abort signal of each. */
function fakeServer() {
  const requests: { url: string; signal: AbortSignal; answer: () => void }[] = [];
  vi.spyOn(window, "fetch").mockImplementation(
    (input, init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init!.signal!;
        signal.addEventListener("abort", () => reject(signal.reason));
        requests.push({ url: String(input), signal, answer: () => resolve(new Response(new Blob(["png"]))) });
      }),
  );
  return requests;
}

function signedInWrapper() {
  const store = makeStore();
  store.dispatch(signedIn({ accessToken: "token", accessTokenExpiresAt: "2099-01-01T00:00:00Z" }));
  return function SignedIn({ children }: { children: ReactNode }) {
    return <Provider store={store}>{children}</Provider>;
  };
}

describe("an image of a conversation", () => {
  test("is not downloaded while far from the screen, and is once it comes near", async () => {
    const requests = fakeServer();
    const { result, rerender } = await renderHook((level: VisibilityLevel = 0) => useChatImage("/img", level), {
      initialProps: 0,
      wrapper: signedInWrapper(),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests).toHaveLength(0);

    await rerender(1);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0].answer();
    await vi.waitFor(() => expect(result.current).toMatch(/^blob:/));
  });

  test("stops downloading when it goes far from the screen before it is there, and starts afresh when it comes back", async () => {
    const requests = fakeServer();
    const { result, rerender } = await renderHook((level: VisibilityLevel = 2) => useChatImage("/img", level), {
      initialProps: 2,
      wrapper: signedInWrapper(),
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));

    await rerender(0);
    await vi.waitFor(() => expect(requests[0].signal.aborted).toBe(true));

    await rerender(1);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    requests[1].answer();
    await vi.waitFor(() => expect(result.current).toMatch(/^blob:/));
  });

  test("stays once it is there, when it goes far from the screen", async () => {
    const requests = fakeServer();
    const { result, rerender } = await renderHook((level: VisibilityLevel = 2) => useChatImage("/img", level), {
      initialProps: 2,
      wrapper: signedInWrapper(),
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0].answer();
    await vi.waitFor(() => expect(result.current).toMatch(/^blob:/));
    const url = result.current;

    await rerender(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current).toBe(url);
    expect(requests).toHaveLength(1);
  });

  test("is stopped when the component showing it goes before it is there", async () => {
    const requests = fakeServer();
    const { unmount } = await renderHook(() => useChatImage("/img", true), { wrapper: signedInWrapper() });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await unmount();
    await vi.waitFor(() => expect(requests[0].signal.aborted).toBe(true));
  });
});
