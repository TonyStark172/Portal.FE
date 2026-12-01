import { describe, expect, test } from "vitest";
import { translate } from "@/shared/i18n/locale";
import { ALL_ALLOWED } from "./groupRoles";
import {
  AUTO_DELETE_CHOICES,
  AUTO_DELETE_PRESETS,
  autoDeleteLabel,
  canChangeAutoDelete,
  DAY,
  isAllowedAutoDelete,
  isExpired,
  MONTH,
  nextExpiry,
  remainingLabel,
  WEEK,
  withoutExpired,
  YEAR,
} from "./autoDelete";

const vi = (key: string) => translate(key, "vi-VN");
const en = (key: string) => translate(key, "en-US");

describe("the times a conversation's messages can delete themselves after", () => {
  test("are the server's: off, 1–6 days, 1–3 weeks, 1–6 months of 30 days, a year", () => {
    expect(AUTO_DELETE_PRESETS).toEqual([0, 86400, 604800, 2592000]);
    expect(AUTO_DELETE_CHOICES).toEqual([
      86400, 172800, 259200, 345600, 432000, 518400,
      604800, 1209600, 1814400,
      2592000, 5184000, 7776000, 10368000, 12960000, 15552000,
      31536000,
    ]);
    expect(AUTO_DELETE_PRESETS.every(isAllowedAutoDelete)).toBe(true);
    expect([0, ...AUTO_DELETE_CHOICES].every(isAllowedAutoDelete)).toBe(true);
    expect([3600, 7 * DAY + 1, 4 * WEEK, 7 * MONTH, 2 * YEAR, -DAY].some(isAllowedAutoDelete)).toBe(false);
  });

  test("are said in their largest whole unit", () => {
    expect(autoDeleteLabel(0, vi)).toBe("Tắt");
    expect(autoDeleteLabel(DAY, vi)).toBe("1 ngày");
    expect(autoDeleteLabel(6 * DAY, vi)).toBe("6 ngày");
    expect(autoDeleteLabel(WEEK, vi)).toBe("1 tuần");
    expect(autoDeleteLabel(2 * WEEK, vi)).toBe("2 tuần");
    expect(autoDeleteLabel(MONTH, vi)).toBe("1 tháng");
    expect(autoDeleteLabel(3 * MONTH, vi)).toBe("3 tháng");
    expect(autoDeleteLabel(YEAR, vi)).toBe("1 năm");
  });

  test("are said in English with plurals", () => {
    expect(autoDeleteLabel(0, en)).toBe("Off");
    expect(autoDeleteLabel(DAY, en)).toBe("1 day");
    expect(autoDeleteLabel(3 * DAY, en)).toBe("3 days");
    expect(autoDeleteLabel(WEEK, en)).toBe("1 week");
    expect(autoDeleteLabel(3 * WEEK, en)).toBe("3 weeks");
    expect(autoDeleteLabel(MONTH, en)).toBe("1 month");
    expect(autoDeleteLabel(6 * MONTH, en)).toBe("6 months");
    expect(autoDeleteLabel(YEAR, en)).toBe("1 year");
  });
});

describe("the time left before a message deletes itself", () => {
  const minutes = (n: number) => n * 60_000;
  test("is said in whole days, hours or minutes, rounded down", () => {
    expect(remainingLabel(minutes(7 * 24 * 60) - 1, vi)).toBe("6 ngày");
    expect(remainingLabel(minutes(24 * 60), vi)).toBe("1 ngày");
    expect(remainingLabel(minutes(24 * 60) - 1, vi)).toBe("23 giờ");
    expect(remainingLabel(minutes(60), vi)).toBe("1 giờ");
    expect(remainingLabel(minutes(5) + 59_000, vi)).toBe("5 phút");
    expect(remainingLabel(59_000, vi)).toBe("dưới 1 phút");
    expect(remainingLabel(-5_000, vi)).toBe("dưới 1 phút");
  });

  test("is said in English with plurals", () => {
    expect(remainingLabel(minutes(2 * 24 * 60), en)).toBe("2 days");
    expect(remainingLabel(minutes(60), en)).toBe("1 hour");
    expect(remainingLabel(minutes(1), en)).toBe("1 minute");
    expect(remainingLabel(minutes(5), en)).toBe("5 minutes");
    expect(remainingLabel(1_000, en)).toBe("less than a minute");
  });
});

describe("who may change it", () => {
  const group = (myRole: "Leader" | "Deputy" | "Member", changeInfo: boolean, dissolvedAt: string | null = null) =>
    canChangeAutoDelete({ isGroup: true, myRole, memberPermissions: { ...ALL_ALLOWED, changeInfo }, dissolvedAt });

  test("either person in a direct conversation", () => {
    expect(canChangeAutoDelete({ isGroup: false, myRole: "Member", memberPermissions: ALL_ALLOWED, dissolvedAt: null })).toBe(true);
  });

  test("in a group the leader and deputies always, a member when allowed to change the group's info", () => {
    expect(group("Leader", false)).toBe(true);
    expect(group("Deputy", false)).toBe(true);
    expect(group("Member", false)).toBe(false);
    expect(group("Member", true)).toBe(true);
  });

  test("nobody in a dissolved group", () => {
    expect(group("Leader", true, "2026-11-28T08:00:00Z")).toBe(false);
  });
});

describe("messages whose time has come", () => {
  const now = Date.parse("2026-11-29T10:00:00Z");
  const at = (offsetMs: number) => ({ expiresAt: new Date(now + offsetMs).toISOString() });

  test("are those whose expiry is now or past; one without never is", () => {
    expect(isExpired(at(0), now)).toBe(true);
    expect(isExpired(at(-1), now)).toBe(true);
    expect(isExpired(at(1), now)).toBe(false);
    expect(isExpired({ expiresAt: null }, now)).toBe(false);
  });

  test("are left out, the list kept as it is when none has gone", () => {
    const list = [at(5_000), { expiresAt: null }, at(-5_000)];
    expect(withoutExpired(list, now)).toEqual([list[0], list[1]]);
    const kept = [at(5_000), { expiresAt: null }];
    expect(withoutExpired(kept, now)).toBe(kept);
  });

  test("the next one to go is the soonest still to come", () => {
    expect(nextExpiry([at(9_000), at(-1_000), { expiresAt: null }, at(3_000)], now)).toBe(now + 3_000);
    expect(nextExpiry([at(-1_000), { expiresAt: null }], now)).toBeNull();
  });
});
