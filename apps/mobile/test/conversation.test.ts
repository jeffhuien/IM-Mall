import type { ConversationSummary, Message } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import {
  MAX_LENGTH,
  RECALL_WINDOW_MS,
  type RecallCheck,
  canRecall,
  dayKeyOf,
  formatClock,
  formatDayLabel,
  formatListTime,
  messageLength,
  messagePreview,
  newestFirst,
  summaryOf,
  titleOf,
} from "../src/conversation";

const ME = "me";
const base = { memberCount: 2, lastSeq: 0, lastMessageAt: null, createdAt: "2026-01-01T00:00:00Z", canSend: true, unreadCount: 0, myRole: "member", mentionedMe: false } as const;
const direct = (extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  ...base,
  id: "d",
  type: "direct",
  title: null,
  peer: { id: "p", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false },
  lastMessage: null,
  ...extra,
});
const group = (extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ ...base, id: "g", type: "group", title: "项目组", peer: null, lastMessage: null, ...extra });
const last = (senderId: string, content: string, extra = {}) => ({
  seq: 1,
  senderId,
  senderName: senderId === ME ? "我" : "Bob",
  type: "text" as const,
  content,
  createdAt: "2026-01-01T00:00:00Z",
  recalledBy: null,
  recalledByName: null,
  ...extra,
});

describe("titleOf", () => {
  it("群聊显示群名，私聊显示对方展示名", () => {
    expect(titleOf(group())).toBe("项目组");
    expect(titleOf(direct())).toBe("Bob");
  });
});

describe("summaryOf", () => {
  it("私聊：别人发的直接显示内容，自己发的加“你：”", () => {
    expect(summaryOf(direct({ lastMessage: last("p", "你好") }), ME)).toBe("你好");
    expect(summaryOf(direct({ lastMessage: last(ME, "好的") }), ME)).toBe("你：好的");
  });

  it("群聊：别人发的加发送者名字", () => {
    expect(summaryOf(group({ lastMessage: last("p", "开会") }), ME)).toBe("Bob：开会");
  });

  it("新建的群聊没有消息时显示提示，私聊为空", () => {
    expect(summaryOf(group(), ME)).toBe("群聊已创建，打个招呼吧");
    expect(summaryOf(direct(), ME)).toBe("");
  });

  it("撤回的消息显示撤回提示", () => {
    expect(summaryOf(direct({ lastMessage: last("p", "", { recalledBy: "p", recalledByName: "Bob" }) }), ME)).toBe("Bob 撤回了一条消息");
    expect(summaryOf(direct({ lastMessage: last(ME, "", { recalledBy: ME, recalledByName: "我" }) }), ME)).toBe("你撤回了一条消息");
  });
});

const msg = (extra: Partial<Message>) => ({ type: "text", content: "", ...extra }) as Message;

describe("messagePreview", () => {
  it("图片、文件显示占位文字", () => {
    expect(messagePreview(msg({ type: "image" }))).toBe("[图片]");
    expect(messagePreview(msg({ type: "file" }))).toBe("[文件]");
  });

  it("文字换行变空格，超过 60 个字符截断（按码点）", () => {
    expect(messagePreview(msg({ content: "第一行\n第二行" }))).toBe("第一行 第二行");
    expect([...messagePreview(msg({ content: "😀".repeat(80) }))]).toHaveLength(60);
  });
});

describe("newestFirst", () => {
  it("按最近消息时间倒序，没有消息的按创建时间，相同时按 id 倒序", () => {
    const a = direct({ id: "a", lastMessageAt: "2026-02-01T00:00:00Z" });
    const b = group({ id: "b" }); // 创建于 2026-01-01
    const c = group({ id: "c" });
    expect([b, a, c].toSorted(newestFirst).map(item => item.id)).toEqual(["a", "c", "b"]);
  });
});

describe("formatListTime", () => {
  const now = new Date(2026, 5, 15, 12, 0);

  it("今天显示时:分，昨天显示“昨天”，今年显示月-日，更早加年份", () => {
    expect(formatListTime(new Date(2026, 5, 15, 9, 5).toISOString(), now)).toBe("09:05");
    expect(formatListTime(new Date(2026, 5, 14, 23, 0).toISOString(), now)).toBe("昨天");
    expect(formatListTime(new Date(2026, 2, 3, 8, 0).toISOString(), now)).toBe("03-03");
    expect(formatListTime(new Date(2025, 2, 3, 8, 0).toISOString(), now)).toBe("2025-03-03");
    expect(formatListTime(null, now)).toBe("");
  });
});

describe("聊天页的时间与字数", () => {
  const NOW = new Date(2026, 5, 15, 12, 0);

  it("formatClock：时:分补零", () => {
    expect(formatClock(new Date(2026, 5, 15, 9, 5).toISOString())).toBe("09:05");
  });

  it("formatDayLabel：今天、昨天、今年“M月D日”、跨年加年份", () => {
    expect(formatDayLabel(new Date(2026, 5, 15, 1, 0).toISOString(), NOW)).toBe("今天");
    expect(formatDayLabel(new Date(2026, 5, 14, 23, 0).toISOString(), NOW)).toBe("昨天");
    expect(formatDayLabel(new Date(2026, 2, 3).toISOString(), NOW)).toBe("3月3日");
    expect(formatDayLabel(new Date(2025, 11, 31).toISOString(), NOW)).toBe("2025年12月31日");
  });

  it("dayKeyOf：同一天相同，不同天不同", () => {
    expect(dayKeyOf(new Date(2026, 5, 15, 0, 1).toISOString())).toBe(dayKeyOf(new Date(2026, 5, 15, 23, 59).toISOString()));
    expect(dayKeyOf(new Date(2026, 5, 15).toISOString())).not.toBe(dayKeyOf(new Date(2026, 5, 16).toISOString()));
  });

  it("messageLength：去掉首尾空白，换行统一，表情符号算 1 个", () => {
    expect(messageLength("  你好  ")).toBe(2);
    expect(messageLength("a\r\nb")).toBe(3);
    expect(messageLength("😀😀")).toBe(2);
    expect(messageLength("   ")).toBe(0);
    expect(MAX_LENGTH).toBe(2000);
  });
});

describe("canRecall（与 Web 端 canRecall、服务端 recall_denied 一致）", () => {
  const NOW = Date.parse("2026-01-01T12:00:00Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const check = (extra: Partial<RecallCheck> = {}): RecallCheck => ({
    conversationType: "group",
    myId: "me",
    myRole: "member",
    muted: false,
    senderId: "me",
    senderRole: "member",
    createdAt: ago(30_000),
    now: NOW,
    ...extra,
  });

  it("自己的消息：2 分钟内可以，超过不行（私聊、群聊相同）", () => {
    expect(canRecall(check())).toBe(true);
    expect(canRecall(check({ createdAt: ago(RECALL_WINDOW_MS) }))).toBe(true);
    expect(canRecall(check({ createdAt: ago(RECALL_WINDOW_MS + 1) }))).toBe(false);
    expect(canRecall(check({ conversationType: "direct", createdAt: ago(RECALL_WINDOW_MS + 1) }))).toBe(false);
    expect(canRecall(check({ conversationType: "direct" }))).toBe(true);
  });

  it("私聊不能撤回对方的消息", () => {
    expect(canRecall(check({ conversationType: "direct", senderId: "bob", myRole: "owner" }))).toBe(false);
  });

  it("群主可以撤回任何人的消息，不限时间；管理员只能撤回普通成员的，包括已不在群里的发送者", () => {
    const old = ago(10 * RECALL_WINDOW_MS);
    expect(canRecall(check({ myRole: "owner", senderId: "bob", senderRole: "admin", createdAt: old }))).toBe(true);
    expect(canRecall(check({ myRole: "admin", senderId: "bob", senderRole: "member", createdAt: old }))).toBe(true);
    expect(canRecall(check({ myRole: "admin", senderId: "bob", senderRole: undefined, createdAt: old }))).toBe(true);
    expect(canRecall(check({ myRole: "admin", senderId: "bob", senderRole: "admin", createdAt: old }))).toBe(false);
    expect(canRecall(check({ myRole: "admin", senderId: "bob", senderRole: "owner", createdAt: old }))).toBe(false);
  });

  it("普通成员不能撤回别人的消息；被禁言时自己的消息也不能撤回", () => {
    expect(canRecall(check({ senderId: "bob" }))).toBe(false);
    expect(canRecall(check({ muted: true }))).toBe(false);
    expect(canRecall(check({ muted: true, myRole: "owner" }))).toBe(false);
  });
});
