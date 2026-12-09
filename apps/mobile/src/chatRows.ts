// 聊天页的消息列表：把已确认的消息和发送中的消息整理成一行行要显示的内容，对应 apps/web/src/pages/index.vue 的 rows。
import type { Message } from "@im-mall/api-client";
import { dayKeyOf, formatClock, formatDayLabel, recallText } from "./conversation";
import type { PendingMessage } from "./stores/messages";

export type ChatRow =
  | { kind: "day"; key: string; label: string }
  | { kind: "recalled"; key: string; text: string }
  | {
      kind: "msg";
      key: string;
      mine: boolean;
      senderName: string;
      avatarUrl: string | null;
      /** 文字消息的正文；图片、文件在 M06、M07 之前显示占位文字。 */
      text: string;
      /** 气泡下方的小字：时间、“发送中…”或失败原因。 */
      meta: string;
      status: "sent" | "sending" | "failed";
      /** 只有发送中、发送失败的消息有，用来重试或删除。 */
      clientMessageId: string | null;
    };

const PLACEHOLDERS: Record<string, string> = { image: "[图片]", file: "[文件]" };

/** 按时间从早到晚的行：已确认的消息在前，未确认的按发送顺序接在末尾；日期变化处插入日期分隔。 */
export function buildChatRows(messages: Message[], pending: PendingMessage[], me: { id: string; displayName: string; avatarUrl: string | null }, now = new Date()): ChatRow[] {
  const rows: ChatRow[] = [];
  let day = "";
  const markDay = (iso: string, key: string) => {
    const current = dayKeyOf(iso);
    if (current === day) return;
    day = current;
    rows.push({ kind: "day", key: `d-${key}`, label: formatDayLabel(iso, now) });
  };
  for (const m of messages) {
    markDay(m.createdAt, m.id);
    if (m.recall) {
      rows.push({
        kind: "recalled",
        key: m.id,
        text: recallText(me.id, { id: m.sender.id, name: m.sender.displayName }, { id: m.recall.by.id, name: m.recall.by.displayName }),
      });
      continue;
    }
    rows.push({
      kind: "msg",
      key: m.id,
      mine: m.sender.id === me.id,
      senderName: m.sender.displayName,
      avatarUrl: m.sender.avatarUrl ?? null,
      text: PLACEHOLDERS[m.type] ?? m.content,
      meta: formatClock(m.createdAt),
      status: "sent",
      clientMessageId: null,
    });
  }
  for (const p of pending) {
    markDay(p.createdAt, p.clientMessageId);
    rows.push({
      kind: "msg",
      key: `p-${p.clientMessageId}`,
      mine: true,
      senderName: me.displayName,
      avatarUrl: me.avatarUrl,
      text: p.content,
      meta: p.state === "failed" ? (p.error ?? "发送失败") : "发送中…",
      status: p.state,
      clientMessageId: p.clientMessageId,
    });
  }
  return rows;
}
