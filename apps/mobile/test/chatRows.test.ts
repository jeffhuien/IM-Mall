import type { Message } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import { buildChatRows } from "../src/chatRows";
import type { PendingAttachment, PendingMessage } from "../src/stores/messages";

const me = { id: "me", displayName: "我", avatarUrl: null };
const bob = { id: "bob", username: "bob", displayName: "Bob", avatarUrl: "http://a/b.png", isBot: false };
const NOW = new Date(2026, 0, 3, 12, 0);

const msg = (seq: number, extra: Partial<Message> = {}, at = new Date(2026, 0, 3, 9, seq)) =>
  ({
    id: `m${seq}`,
    conversationId: "c1",
    seq,
    sender: bob,
    clientMessageId: `cm${seq}`,
    type: "text",
    content: `消息${seq}`,
    file: null,
    createdAt: at.toISOString(),
    recall: null,
    mentions: [],
    ...extra,
  }) as Message;
const pending = (id: string, extra: Partial<PendingMessage> = {}): PendingMessage => ({
  clientMessageId: id,
  content: `待发${id}`,
  attachment: null,
  mentions: [],
  createdAt: new Date(2026, 0, 3, 11, 0).toISOString(),
  state: "sending",
  error: null,
  ...extra,
});

describe("buildChatRows", () => {
  it("自己和别人的消息分开，日期变化处插入分隔（今天、昨天、更早）", () => {
    const rows = buildChatRows([msg(1, {}, new Date(2025, 11, 20, 8, 5)), msg(2, {}, new Date(2026, 0, 2, 23, 59)), msg(3, { sender: { ...bob, id: "me" } } as Partial<Message>), msg(4)], [], me, NOW);

    expect(rows.map(row => (row.kind === "day" ? `日:${row.label}` : row.kind))).toEqual(["日:2025年12月20日", "msg", "日:昨天", "msg", "日:今天", "msg", "msg"]);
    const mine = rows.filter(row => row.kind === "msg").map(row => row.mine);
    expect(mine).toEqual([false, false, true, false]);
  });

  it("同一天的消息只有一个日期分隔；时间显示为时:分", () => {
    const rows = buildChatRows([msg(1), msg(2)], [], me, NOW);
    expect(rows.filter(row => row.kind === "day")).toHaveLength(1);
    expect(rows[1]).toMatchObject({ kind: "msg", text: "消息1", meta: "09:01", status: "sent", senderName: "Bob", avatarUrl: "http://a/b.png" });
  });

  it("发送中、发送失败的消息按顺序接在末尾，失败的显示原因并带 clientMessageId", () => {
    const rows = buildChatRows([msg(1)], [pending("a"), pending("b", { state: "failed", error: "网络异常，消息未发送成功" })], me, NOW);
    const tail = rows.slice(-2);
    expect(tail[0]).toMatchObject({ kind: "msg", mine: true, status: "sending", meta: "发送中…", clientMessageId: "a", senderName: "我" });
    expect(tail[1]).toMatchObject({ status: "failed", meta: "网络异常，消息未发送成功", clientMessageId: "b" });
  });

  it("非文字消息先显示占位文字；撤回的消息显示撤回提示", () => {
    const rows = buildChatRows([msg(1, { type: "image", content: "" }), msg(2, { type: "file", content: "" }), msg(3, { recall: { by: bob, at: "2026-01-03T09:10:00Z" } })], [], me, NOW);
    expect(rows.filter(row => row.kind !== "day").map(row => (row.kind === "recalled" ? row.text : row.text))).toEqual(["[图片]", "[文件]", "Bob 撤回了一条消息"]);
  });

  it("图片、文件消息带文件信息；没有文件信息（存储未开启）时仍显示占位文字", () => {
    const file = { id: "f1", name: "a.png", size: 10, contentType: "image/png", width: 80, height: 60, url: "https://x/a", urlExpiresAt: null, thumbnailUrl: "https://x/t" };
    const rows = buildChatRows(
      [msg(1, { type: "image", content: "", file }), msg(2, { type: "file", content: "", file: { ...file, id: "f2", name: "a.pdf" } }), msg(3, { type: "image", content: "", file: null })],
      [],
      me,
      NOW,
    );
    const msgs = rows.filter(row => row.kind === "msg");
    expect(msgs[0]).toMatchObject({ file: { kind: "image", info: { id: "f1" } } });
    expect(msgs[1]).toMatchObject({ file: { kind: "file", info: { name: "a.pdf" } } });
    expect(msgs[2]).toMatchObject({ file: null, text: "[图片]" });
  });

  it("发送中的附件按已发送的样子显示本地文件；上传中显示进度，上传完成后显示“发送中…”", () => {
    const attachment: PendingAttachment = { kind: "image", uri: "file:///cache/a.jpg", name: "a.jpg", mimeType: "image/jpeg", size: 1000, width: 400, height: 300, progress: 40, fileId: null };
    const rows = buildChatRows([], [pending("a", { content: "", attachment }), pending("b", { content: "", attachment: { ...attachment, fileId: "f1", progress: 100 } })], me, NOW);
    const msgs = rows.filter(row => row.kind === "msg");
    expect(msgs[0]).toMatchObject({
      meta: "上传中 40%",
      progress: 40,
      file: { kind: "image", info: { id: "p-a", url: "file:///cache/a.jpg", thumbnailUrl: null, width: 400, height: 300, name: "a.jpg" } },
    });
    expect(msgs[1]).toMatchObject({ meta: "发送中…", progress: null });
  });

  it("@提及：按成员当前昵称切出片段，提及了我的消息 mentionsMe 为 true；已不在群里的成员不高亮", () => {
    const members = [
      { id: "me", name: "我" },
      { id: "bob", name: "Bob" },
    ];
    const rows = buildChatRows([msg(1, { content: "@我 看下 @Bob @Carl", mentions: ["me", "bob", "carl"] }), msg(2)], [], me, NOW, members);
    const [first, second] = rows.filter(row => row.kind === "msg");
    expect(first).toMatchObject({ mentionsMe: true });
    expect(first!.kind === "msg" && first.segments).toEqual([
      { text: "@我", target: { id: "me", name: "我" } },
      { text: " 看下 ", target: null },
      { text: "@Bob", target: { id: "bob", name: "Bob" } },
      { text: " @Carl", target: null },
    ]);
    expect(second).toMatchObject({ mentionsMe: false, segments: [{ text: "消息2", target: null }] });
  });

  it("待发送的消息也按 mentions 切片段（不高亮整条）；已发送的消息带上原始消息，发送中的没有", () => {
    const members = [{ id: "bob", name: "Bob" }];
    const rows = buildChatRows([msg(1)], [pending("a", { content: "@Bob 在吗", mentions: ["bob"] })], me, NOW, members);
    const [sent, waiting] = rows.filter(row => row.kind === "msg");
    expect(sent).toMatchObject({ message: { id: "m1" } });
    expect(waiting).toMatchObject({
      mentionsMe: false,
      message: null,
      segments: [
        { text: "@Bob", target: { id: "bob" } },
        { text: " 在吗", target: null },
      ],
    });
  });

  it("机器人发的消息带 bot 标记；ai_action 消息带确认卡片内容，其他消息没有", () => {
    const bot = { ...bob, id: "bot", displayName: "AI 助手", isBot: true };
    const action = { id: "a1", tool: "create_group", status: "pending", expiresAt: "2099-01-01T00:00:00Z", items: [], resultText: null, resultConversationId: null } as Message["action"];
    const rows = buildChatRows([msg(1), msg(2, { sender: bot, type: "ai_action", content: "", action }), msg(3, { sender: bot, content: "你好" })], [pending("a")], me, NOW);
    const [text, card, reply, waiting] = rows.filter(row => row.kind === "msg");
    expect(text).toMatchObject({ bot: false, action: null });
    expect(card).toMatchObject({ bot: true, action: { id: "a1" } });
    expect(reply).toMatchObject({ bot: true, action: null, text: "你好" });
    expect(waiting).toMatchObject({ bot: false, action: null });
  });
});
