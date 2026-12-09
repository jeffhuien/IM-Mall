// 会话列表用到的纯函数，对应 apps/web/src/stores/conversations.ts 与 apps/web/src/composables/chat.ts 中的同名函数。
import type { ConversationDetail, ConversationSummary, Message } from "@im-mall/api-client";

const PREVIEW_LENGTH = 60;

/** 按最近消息时间倒序，还没有消息的按创建时间；相同时按 id 倒序。ISO 时间字符串可以直接按字典序比较。 */
export function newestFirst(a: ConversationSummary, b: ConversationSummary): number {
  const byTime = (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt);
  return byTime || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0);
}

/** 消息摘要，与服务端的一致：图片、文件显示占位文字，文字截取前 60 个字符。 */
export function messagePreview(message: Message): string {
  if (message.type === "image") return "[图片]";
  if (message.type === "file") return "[文件]";
  return [...message.content].slice(0, PREVIEW_LENGTH).join("").replaceAll("\n", " ");
}

/** 会话详情转为列表项。 */
export function summaryOfDetail(detail: ConversationDetail): ConversationSummary {
  const { creatorId: _creatorId, members: _members, ...summary } = detail;
  return summary;
}

/** 会话名称：群名，私聊显示对方的展示名。 */
export function titleOf(c: ConversationSummary): string {
  return c.type === "group" ? (c.title ?? "群聊") : (c.peer?.displayName ?? "私聊");
}

/** 撤回提示：消息区与会话列表共用。 */
export function recallText(myId: string, sender: { id: string; name: string }, recaller: { id: string; name: string }): string {
  if (recaller.id === myId) return sender.id === myId ? "你撤回了一条消息" : `你撤回了 ${sender.name} 的一条消息`;
  if (recaller.id === sender.id) return `${recaller.name} 撤回了一条消息`;
  return `${recaller.name} 撤回了${sender.id === myId ? "你" : ` ${sender.name} `}的一条消息`;
}

/** 发送者撤回自己消息的时限，与服务端相同。客户端只用它决定是否显示“撤回”，服务端是最终判断。 */
export const RECALL_WINDOW_MS = 2 * 60 * 1000;

export type MemberRole = "owner" | "admin" | "member";

export type RecallCheck = {
  conversationType: "direct" | "group";
  myId: string;
  myRole: MemberRole;
  /** 自己在群里被禁言（被禁言时不能撤回）。 */
  muted: boolean;
  senderId: string;
  /** 发送者当前的角色；已不在群里（或成员列表还没加载）时为 undefined，按普通成员处理。 */
  senderRole: MemberRole | undefined;
  createdAt: string;
  now: number;
};

/** 是否显示“撤回”，与 Web 端 canRecall、服务端 recall_denied 一致。 */
export function canRecall(c: RecallCheck): boolean {
  const group = c.conversationType === "group";
  if (group && c.muted) return false;
  if (c.senderId === c.myId && c.now - Date.parse(c.createdAt) <= RECALL_WINDOW_MS) return true;
  if (!group) return false;
  return c.myRole === "owner" || (c.myRole === "admin" && (c.senderRole ?? "member") === "member");
}

/** 会话列表中的摘要（不含“[有人@我]”前缀，由界面单独显示）：群聊和别人发的消息前面加发送者。 */
export function summaryOf(c: ConversationSummary, myId: string): string {
  const last = c.lastMessage;
  if (!last) return c.type === "group" ? "群聊已创建，打个招呼吧" : "";
  if (last.recalledBy) return recallText(myId, { id: last.senderId, name: last.senderName }, { id: last.recalledBy, name: last.recalledByName ?? "" });
  const who = last.senderId === myId ? "你：" : c.type === "group" ? `${last.senderName}：` : "";
  return who + last.content;
}

const pad = (n: number) => String(n).padStart(2, "0");
const isSameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** “时:分”。 */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 消息区的日期分隔：今天、昨天、“M月D日”，跨年加年份。 */
export function formatDayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (isSameDay(date, now)) return "今天";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "昨天";
  const label = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === now.getFullYear() ? label : `${date.getFullYear()}年${label}`;
}

/** 日期分隔用的键：同一天的消息键相同。 */
export function dayKeyOf(iso: string): string {
  return new Date(iso).toDateString();
}

/** 一条文字消息的字数上限，与 Web 端、服务端相同。 */
export const MAX_LENGTH = 2000;

/** 与服务端的字数规则一致：换行统一、去除首尾空白后按码点计（表情符号算 1 个）。 */
export function messageLength(text: string): number {
  return [...text.replace(/\r\n?/g, "\n").trim()].length;
}

/** 会话列表右侧的时间：今天“时:分”，昨天“昨天”，今年“月-日”，更早加年份。 */
export function formatListTime(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (isSameDay(date, now)) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "昨天";
  const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return date.getFullYear() === now.getFullYear() ? monthDay : `${date.getFullYear()}-${monthDay}`;
}
