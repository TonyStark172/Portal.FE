import "@/app/globals.css";
import { Provider } from "react-redux";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { makeStore } from "@/core/store";
import type { ChatAttachmentDto } from "@/shared/api/generated/portalApi";
import { signedIn } from "@/shared/session/sessionSlice";
import { clearImageCache, MAX_PARALLEL_DOWNLOADS } from "../lib/imageCache";
import { ChatAttachments } from "./ChatAttachments";

afterEach(() => {
  clearImageCache();
  vi.restoreAllMocks();
});

function canvas(width: number, height: number): HTMLCanvasElement {
  const element = Object.assign(document.createElement("canvas"), { width, height });
  const context = element.getContext("2d")!;
  context.fillStyle = "#3a7";
  context.fillRect(0, 0, width, height);
  return element;
}

/** A real image file, which the browser can load and decode. */
const png = () => new Promise<Blob>((resolve) => canvas(40, 30).toBlob((blob) => resolve(blob!), "image/png"));
/** What the server sends along with an image: a tiny copy of it as a data URL. */
const tinyPreview = () => canvas(16, 12).toDataURL("image/webp");

function image(id: string, preview: string | null = null): ChatAttachmentDto {
  return { id, kind: "Image", fileName: `${id}.png`, contentType: "image/png", size: 10, width: 800, height: 600, preview };
}

/** Answers image downloads only when the test says so, in the order they were asked for. */
function fakeServer() {
  const requests: { url: string; answer: () => Promise<void> }[] = [];
  vi.spyOn(window, "fetch").mockImplementation(
    (input, init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason));
        requests.push({ url: String(input), answer: async () => resolve(new Response(await png())) });
      }),
  );
  return requests;
}

async function show(attachments: ChatAttachmentDto[]) {
  const store = makeStore();
  store.dispatch(signedIn({ accessToken: "token", accessTokenExpiresAt: "2099-01-01T00:00:00Z" }));
  return render(
    <Provider store={store}>
      <ChatAttachments attachments={attachments} mine={false} />
    </Provider>,
  );
}

const previewOf = (root: Element) => root.querySelector<HTMLImageElement>('img[src^="data:"]');
const skeletonOf = (root: Element) => root.querySelector(".skeleton");

describe("an image in a bubble, before its smaller copy is there", () => {
  test("shows its blurred tiny copy, which gives way to the smaller copy once that has come", async () => {
    const requests = fakeServer();
    const preview = tinyPreview();
    const { container } = await show([image("i1", preview)]);

    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const blurred = previewOf(container)!;
    expect(blurred.src).toBe(preview);
    expect(blurred.alt).toBe("");
    expect(blurred.getAttribute("aria-hidden")).toBe("true");
    expect(skeletonOf(container)).toBeNull();

    await requests[0].answer();
    const thumbnail = page.getByRole("img", { name: "i1.png" });
    await expect.element(thumbnail).toHaveClass(/opacity-100/);
    await vi.waitFor(() => expect(previewOf(container)).toBeNull());
  });

  test("shows a placeholder when the server has no tiny copy of it", async () => {
    const requests = fakeServer();
    const { container } = await show([image("i1")]);

    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(skeletonOf(container)).not.toBeNull();
    expect(previewOf(container)).toBeNull();

    await requests[0].answer();
    await expect.element(page.getByRole("img", { name: "i1.png" })).toHaveClass(/opacity-100/);
    expect(skeletonOf(container)).toBeNull();
  });

  test("blurs the tiny copies of the images of a grid too", async () => {
    fakeServer();
    const { container } = await show([image("i1", tinyPreview()), image("i2", tinyPreview())]);
    await vi.waitFor(() => expect(container.querySelectorAll('img[src^="data:"]')).toHaveLength(2));
    expect(skeletonOf(container)).toBeNull();
  });
});

describe("an image opened in a bubble", () => {
  test("is downloaded before the smaller copies still waiting their turn", async () => {
    const requests = fakeServer();
    const images = Array.from({ length: MAX_PARALLEL_DOWNLOADS + 2 }, (_, i) => image(`i${i + 1}`));
    await show(images);
    await vi.waitFor(() => expect(requests).toHaveLength(MAX_PARALLEL_DOWNLOADS));

    const last = images.at(-1)!;
    await page.getByRole("button", { name: `Xem ảnh ${last.fileName}` }).click();
    await requests[0].answer();

    await vi.waitFor(() => expect(requests).toHaveLength(MAX_PARALLEL_DOWNLOADS + 1));
    expect(requests.at(-1)!.url).toMatch(new RegExp(`/attachments/${last.id}$`));
  });
});
