import { describe, expect, it } from "vitest";
import {
  avatarClassOf,
  canRecall,
  dayKeyOf,
  formatClock,
  formatDayLabel,
  formatListTime,
  initialOfName,
  mentionedIds,
  mentionQuery,
  mentionSegments,
  messageLength,
  RECALL_WINDOW_MS,
  type RecallCheck,
  recallText,
} from "../src/composables/chat";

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

describe("canRecall（docs/design/P2-04 1.1 节）", () => {
  const sent = Date.parse("2026-11-24T08:00:00Z");
  const base: RecallCheck = { conversationType: "group", myId: "me", myRole: "member", muted: false, senderId: "me", senderRole: "member", createdAt: new Date(sent).toISOString(), now: sent };
  const late = sent + RECALL_WINDOW_MS + 1;

  it("自己的消息 2 分钟内可以撤回，超时后不行；私聊相同", () => {
    expect(canRecall(base)).toBe(true);
    expect(canRecall({ ...base, now: sent + RECALL_WINDOW_MS })).toBe(true);
    expect(canRecall({ ...base, now: late })).toBe(false);
    expect(canRecall({ ...base, conversationType: "direct", now: late })).toBe(false);
    expect(canRecall({ ...base, conversationType: "direct", senderId: "peer", myRole: "member" })).toBe(false);
  });

  it("群主撤回任何消息，管理员只能撤回普通成员的消息，不限时间", () => {
    const other = { ...base, senderId: "x", now: late };
    expect(canRecall({ ...other, myRole: "owner", senderRole: "admin" })).toBe(true);
    expect(canRecall({ ...base, myRole: "owner", now: late })).toBe(true);
    expect(canRecall({ ...other, myRole: "admin", senderRole: "member" })).toBe(true);
    expect(canRecall({ ...other, myRole: "admin", senderRole: undefined })).toBe(true); // 已退群按普通成员
    expect(canRecall({ ...other, myRole: "admin", senderRole: "owner" })).toBe(false);
    expect(canRecall({ ...base, myRole: "admin", senderRole: "admin", now: late })).toBe(false);
    expect(canRecall({ ...other, myRole: "member" })).toBe(false);
  });

  it("群聊中被禁言时不能撤回，包括自己 2 分钟内的消息", () => {
    expect(canRecall({ ...base, muted: true })).toBe(false);
  });
});

describe("recallText", () => {
  const me = { id: "me", name: "我" };
  const bob = { id: "bob", name: "Bob" };
  const carol = { id: "carol", name: "Carol" };
  it("按撤回者与发送者生成提示", () => {
    expect(recallText("me", me, me)).toBe("你撤回了一条消息");
    expect(recallText("me", bob, me)).toBe("你撤回了 Bob 的一条消息");
    expect(recallText("me", bob, bob)).toBe("Bob 撤回了一条消息");
    expect(recallText("me", carol, bob)).toBe("Bob 撤回了 Carol 的一条消息");
    expect(recallText("me", me, bob)).toBe("Bob 撤回了你的一条消息");
  });
});

describe("@提及（P3-03）", () => {
  const BOB = { id: "b", name: "Bob" };
  const BO = { id: "o", name: "Bo" };
  const DOT = { id: "d", name: "A.B (测试)" };

  it("mentionSegments：长名字优先，多个提及，没有对应成员的 @ 保持为文字", () => {
    expect(mentionSegments("@Bob 和 @Bo 好，@Carol 呢", [BO, BOB])).toEqual([
      { text: "@Bob", target: BOB },
      { text: " 和 ", target: null },
      { text: "@Bo", target: BO },
      { text: " 好，@Carol 呢", target: null },
    ]);
    expect(mentionSegments("你好@A.B (测试)!", [DOT])).toEqual([
      { text: "你好", target: null },
      { text: "@A.B (测试)", target: DOT },
      { text: "!", target: null },
    ]);
    expect(mentionSegments("没有提及", [BOB])).toEqual([{ text: "没有提及", target: null }]);
    expect(mentionSegments("", [BOB])).toEqual([]);
  });

  it("mentionedIds：去重，最多 20 个，“@Bob” 不算提及 Bo", () => {
    expect(mentionedIds("@Bob @Bob", [BO, BOB])).toEqual(["b"]);
    const many = Array.from({ length: 25 }, (_, i) => ({ id: "u" + i, name: "U" + String(i).padStart(2, "0") }));
    expect(mentionedIds(many.map(m => "@" + m.name).join(" "), many)).toHaveLength(20);
  });

  it("mentionQuery：光标前最近的 @ 到光标之间没有空白", () => {
    expect(mentionQuery("你好 @Bo", 6)).toEqual({ start: 3, query: "Bo" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("@Bob 你好", 8)).toBeNull();
    expect(mentionQuery("没有", 2)).toBeNull();
    expect(mentionQuery("@" + "x".repeat(21), 22)).toBeNull();
  });
});
