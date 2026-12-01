import { afterEach, describe, expect, test, vi } from "vitest";
import { readDraft, readDraftWithMentions, saveDraft } from "./drafts";

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("the unsent text of a conversation", () => {
  test("is read back as it was saved", () => {
    expect(readDraft(1, 5)).toBe("");
    saveDraft(1, 5, "Chào  anh\nmai họp nhé ");
    expect(readDraft(1, 5)).toBe("Chào  anh\nmai họp nhé ");
  });

  test("belongs to one conversation of one user: another user on the same tab never sees it", () => {
    saveDraft(1, 5, "Bí mật");
    expect(readDraft(1, 6)).toBe("");
    expect(readDraft(2, 5)).toBe("");
  });

  test("is removed when saved empty or only blank", () => {
    saveDraft(1, 5, "Chào");
    saveDraft(1, 5, "  \n ");
    expect(readDraft(1, 5)).toBe("");
    expect(sessionStorage.length).toBe(0);
    saveDraft(1, 5, "Chào");
    saveDraft(1, 5, "");
    expect(sessionStorage.length).toBe(0);
  });

  test("keeps the mentions written in it, and lets them go with the text", () => {
    saveDraft(1, 5, "Chào @Lan ơi", [{ userId: 2, offset: 5, length: 4 }]);
    expect(readDraft(1, 5)).toBe("Chào @Lan ơi");
    expect(readDraftWithMentions(1, 5)).toEqual({ text: "Chào @Lan ơi", mentions: [{ userId: 2, offset: 5, length: 4 }] });
    saveDraft(1, 5, "Chào");
    expect(readDraftWithMentions(1, 5)).toEqual({ text: "Chào", mentions: [] });
    saveDraft(1, 5, "Chào @Lan", [{ userId: 2, offset: 5, length: 4 }]);
    saveDraft(1, 5, "");
    expect(sessionStorage.length).toBe(0);
  });

  test("saved before there were mentions (the text alone), reads as it was; mentions that no longer fit are left out", () => {
    sessionStorage.setItem("portal.chatDraft.1.5", "Nháp cũ");
    expect(readDraftWithMentions(1, 5)).toEqual({ text: "Nháp cũ", mentions: [] });
    sessionStorage.setItem("portal.chatDraftMentions.1.5", "không phải JSON");
    expect(readDraftWithMentions(1, 5)).toEqual({ text: "Nháp cũ", mentions: [] });
    sessionStorage.setItem("portal.chatDraftMentions.1.5", JSON.stringify([{ userId: 2, offset: 0, length: 3 }, { userId: 3, offset: 4, length: 9 }]));
    expect(readDraftWithMentions(1, 5).mentions).toEqual([]);
  });

  test("never fails, when the storage is full or not available", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(() => saveDraft(1, 5, "Chào")).not.toThrow();
    expect(() => saveDraft(1, 5, "")).not.toThrow();
    expect(readDraft(1, 5)).toBe("");
    expect(readDraftWithMentions(1, 5)).toEqual({ text: "", mentions: [] });
  });
});
