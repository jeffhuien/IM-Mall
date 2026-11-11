import { describe, expect, it } from "vitest";
import { avatarClassOf, dayKeyOf, formatClock, formatDayLabel, formatListTime, initialOfName, messageLength } from "../src/composables/chat";

// 固定“现在”为本地时间 2026-11-11 12:00，避免依赖运行时的时区与日期。
const NOW = new Date(2026, 10, 11, 12, 0, 0);
const at = (y: number, m: number, d: number, h = 8, min = 5) => new Date(y, m - 1, d, h, min).toISOString();

describe("formatListTime", () => {
  it("今天显示时:分，昨天显示“昨天”，今年显示月-日，更早加年份，没有时间为空", () => {
    expect(formatListTime(at(2026, 11, 11), NOW)).toBe("08:05");
    expect(formatListTime(at(2026, 11, 10), NOW)).toBe("昨天");
    expect(formatListTime(at(2026, 3, 2), NOW)).toBe("03-02");
    expect(formatListTime(at(2025, 12, 31), NOW)).toBe("2025-12-31");
    expect(formatListTime(null, NOW)).toBe("");
  });
});

describe("formatDayLabel / dayKeyOf / formatClock", () => {
  it("日期分隔文案；同一天的键相同", () => {
    expect(formatDayLabel(at(2026, 11, 11), NOW)).toBe("今天");
    expect(formatDayLabel(at(2026, 11, 10), NOW)).toBe("昨天");
    expect(formatDayLabel(at(2026, 3, 2), NOW)).toBe("3月2日");
    expect(formatDayLabel(at(2025, 12, 31), NOW)).toBe("2025年12月31日");
    expect(dayKeyOf(at(2026, 11, 11, 1))).toBe(dayKeyOf(at(2026, 11, 11, 23)));
    expect(dayKeyOf(at(2026, 11, 11))).not.toBe(dayKeyOf(at(2026, 11, 10)));
    expect(formatClock(at(2026, 11, 11, 9, 7))).toBe("09:07");
  });
});

describe("avatarClassOf / initialOfName", () => {
  it("同一个 ID 颜色固定；首字按码点取", () => {
    expect(avatarClassOf("user-1")).toBe(avatarClassOf("user-1"));
    expect(avatarClassOf("user-1")).toMatch(/^bg-\w+-100 text-\w+-800$/);
    expect(initialOfName("alice")).toBe("A");
    expect(initialOfName("  😀 笑")).toBe("😀");
    expect(initialOfName("")).toBe("?");
  });
});

describe("messageLength", () => {
  it("按码点计：表情符号算 1 个，换行统一，去除首尾空白", () => {
    expect(messageLength("  hi  ")).toBe(2);
    expect(messageLength("😀😀")).toBe(2);
    expect(messageLength("a\r\nb")).toBe(3);
    expect(messageLength(" \n ")).toBe(0);
  });
});
