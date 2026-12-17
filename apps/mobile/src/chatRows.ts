// 聊天页的消息列表：把已确认的消息和发送中的消息整理成一行行要显示的内容，对应 apps/web/src/pages/index.vue 的 rows。
import type { AiAction, Message, MessageFile } from "@im-mall/api-client";
import { dayKeyOf, formatClock, formatDayLabel, recallText } from "./conversation";
import { type MentionSegment, type MentionTarget, mentionSegments } from "./mentions";
import type { PendingAttachment, PendingMessage } from "./stores/messages";

export type ChatRow =
  | { kind: "day"; key: string; label: string }
  | { kind: "recalled"; key: string; text: string }
  | {
      kind: "msg";
      key: string;
      mine: boolean;
      senderName: string;
      avatarUrl: string | null;
      /** 发送者是 AI 助手：名字旁显示“机器人”标签。 */
      bot: boolean;
      /** AI 助手的确认卡片（ai_action 消息）；不是卡片时为 null。 */
      action: AiAction | null;
      /** 文字消息的正文；图片、文件取不到文件信息时显示占位文字。 */
      text: string;
      /** 正文按 @昵称 切开的片段；只有文字消息的 @ 片段带 target。 */
      segments: MentionSegment[];
      /** 这条消息 @ 了我：整条高亮。 */
      mentionsMe: boolean;
      /** 已发送（服务端确认过）的消息，长按菜单用；发送中、发送失败的为 null。 */
      message: Message | null;
      /** 图片、文件消息的文件信息；发送中的显示本地文件（id 以 p- 开头，没有下载地址可刷新）。 */
      file: { kind: "image" | "file"; info: MessageFile } | null;
      /** 附件上传进度 0～100；不在上传中（已上传、文字消息、已发送的消息）为 null。 */
      progress: number | null;
      /** 气泡下方的小字：时间、“发送中…”或失败原因。 */
      meta: string;
      status: "sent" | "sending" | "failed";
      /** 只有发送中、发送失败的消息有，用来重试或删除。 */
      clientMessageId: string | null;
    };

const PLACEHOLDERS: Record<string, string> = { image: "[图片]", file: "[文件]" };

/** 待发送的附件按已发送的样子显示：图片用本地文件，文件显示名称和大小。 */
function pendingFile(clientMessageId: string, attachment: PendingAttachment): MessageFile {
  return {
    id: `p-${clientMessageId}`,
    name: attachment.name,
    size: attachment.size,
    contentType: attachment.mimeType,
    width: attachment.width,
    height: attachment.height,
    url: attachment.uri,
    urlExpiresAt: null,
    thumbnailUrl: null,
  };
}

/** 按时间从早到晚的行：已确认的消息在前，未确认的按发送顺序接在末尾；日期变化处插入日期分隔。 */
export function buildChatRows(
  messages: Message[],
  pending: PendingMessage[],
  me: { id: string; displayName: string; avatarUrl: string | null },
  now = new Date(),
  members: readonly MentionTarget[] = [],
): ChatRow[] {
  const rows: ChatRow[] = [];
  // 被提及的成员按当前昵称匹配正文；已不在群里的成员没有昵称，不高亮。
  const nameOf = new Map(members.map(m => [m.id, m.name]));
  const targetsOf = (ids: readonly string[]) => ids.flatMap(id => (nameOf.has(id) ? [{ id, name: nameOf.get(id)! }] : []));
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
      bot: m.sender.isBot,
      action: m.type === "ai_action" ? (m.action ?? null) : null,
      text: PLACEHOLDERS[m.type] ?? m.content,
      segments: mentionSegments(PLACEHOLDERS[m.type] ?? m.content, targetsOf(m.mentions)),
      mentionsMe: m.mentions.includes(me.id),
      message: m,
      file: m.file && (m.type === "image" || m.type === "file") ? { kind: m.type, info: m.file } : null,
      progress: null,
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
      bot: false,
      action: null,
      text: p.content,
      segments: mentionSegments(p.content, targetsOf(p.mentions)),
      mentionsMe: false,
      message: null,
      file: p.attachment ? { kind: p.attachment.kind, info: pendingFile(p.clientMessageId, p.attachment) } : null,
      progress: p.state === "sending" && p.attachment && !p.attachment.fileId ? p.attachment.progress : null,
      meta: p.state === "failed" ? (p.error ?? "发送失败") : p.attachment && !p.attachment.fileId ? `上传中 ${p.attachment.progress}%` : "发送中…",
      status: p.state,
      clientMessageId: p.clientMessageId,
    });
  }
  return rows;
}
