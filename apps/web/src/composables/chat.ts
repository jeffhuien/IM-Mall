// 聊天界面共用的显示小工具：头像颜色、时间文案（docs/design/P1-04 7.4 节：按浏览器本地时区显示）。
import { isAiAssistant } from "./ai";

const AVATAR_PALETTE = [
  "bg-primary-100 text-primary-800",
  "bg-teal-100 text-teal-800",
  "bg-amber-100 text-amber-800",
  "bg-violet-100 text-violet-800",
  "bg-rose-100 text-rose-800",
  "bg-sky-100 text-sky-800",
  "bg-emerald-100 text-emerald-800",
  "bg-orange-100 text-orange-800",
  "bg-fuchsia-100 text-fuchsia-800",
  "bg-lime-100 text-lime-800",
];

/** 按 ID 字符串的哈希取固定色，同一个用户在各处颜色一致。 */
export function avatarClassOf(id: string): string {
  // AI 助手固定用渐变色（docs/design/P3-06 第 6 节）。
  if (isAiAssistant(id)) return "bg-gradient-to-br from-violet-500 to-primary-600 text-white";
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length]!;
}

/** 头像上的首字（按码点取，表情符号不会被截成乱码）。 */
export function initialOfName(name: string): string {
  return ([...name.trim()][0] ?? "?").toUpperCase();
}

/** 头像上的文字：AI 助手固定显示“AI”，其他人取名字首字。 */
export function initialOf(id: string | null | undefined, name: string): string {
  return isAiAssistant(id) ? "AI" : initialOfName(name);
}

const pad = (n: number) => String(n).padStart(2, "0");
const isSameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** “时:分”。 */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  return pad(date.getHours()) + ":" + pad(date.getMinutes());
}

/** 文件大小：B、KB、MB、GB，保留一位小数。 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return (bytes / 1024 / 1024 / 1024).toFixed(1) + " GB";
}

/** 会话列表右侧的时间：今天“时:分”，昨天“昨天”，今年“月-日”，更早加年份。 */
export function formatListTime(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (isSameDay(date, now)) return formatClock(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "昨天";
  const monthDay = pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  return date.getFullYear() === now.getFullYear() ? monthDay : date.getFullYear() + "-" + monthDay;
}

/** 消息区的日期分隔：今天、昨天、“M月D日”，跨年加年份。 */
export function formatDayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (isSameDay(date, now)) return "今天";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "昨天";
  const label = date.getMonth() + 1 + "月" + date.getDate() + "日";
  return date.getFullYear() === now.getFullYear() ? label : date.getFullYear() + "年" + label;
}

/** 日期分隔用的键：同一天的消息键相同。 */
export function dayKeyOf(iso: string): string {
  return new Date(iso).toDateString();
}

/** 与服务端的字数规则一致：换行统一、去除首尾空白后按码点计（表情符号算 1 个）。 */
export function messageLength(text: string): number {
  return [...text.replace(/\r\n?/g, "\n").trim()].length;
}

// ---------- 消息撤回（docs/design/P2-04） ----------

/** 发送者撤回自己消息的时限，与服务端相同。客户端只用它决定是否显示“撤回”，服务端是最终判断。 */
export const RECALL_WINDOW_MS = 2 * 60 * 1000;

export interface RecallCheck {
  conversationType: "direct" | "group";
  myId: string;
  myRole: "owner" | "admin" | "member";
  /** 自己在群里被禁言（被禁言时不能撤回，P2-04 第 10 节 Q2）。 */
  muted: boolean;
  senderId: string;
  /** 发送者当前的角色；已不在群里时为 undefined，按普通成员处理。 */
  senderRole: "owner" | "admin" | "member" | undefined;
  createdAt: string;
  now: number;
}

/** 是否显示“撤回”（P2-04 1.1 节，与后端 recall_denied 一致）。 */
export function canRecall(c: RecallCheck): boolean {
  const group = c.conversationType === "group";
  if (group && c.muted) return false;
  if (c.senderId === c.myId && c.now - Date.parse(c.createdAt) <= RECALL_WINDOW_MS) return true;
  if (!group) return false;
  return c.myRole === "owner" || (c.myRole === "admin" && (c.senderRole ?? "member") === "member");
}

/** 撤回提示（P2-04 6.1 节）：消息区与会话列表共用。 */
export function recallText(myId: string, sender: { id: string; name: string }, recaller: { id: string; name: string }): string {
  if (recaller.id === myId) return sender.id === myId ? "你撤回了一条消息" : `你撤回了 ${sender.name} 的一条消息`;
  if (recaller.id === sender.id) return `${recaller.name} 撤回了一条消息`;
  return `${recaller.name} 撤回了${sender.id === myId ? "你" : ` ${sender.name} `}的一条消息`;
}

// ---------- @提及（docs/design/P3-03） ----------

/** 一条消息最多 @ 的成员数，与服务端相同。 */
export const MENTIONS_MAX = 20;

export interface MentionTarget {
  id: string;
  name: string;
}

/** 正文中的一段：普通文字，或匹配到的“@昵称”（target 为被提及的成员）。 */
export interface MentionSegment {
  text: string;
  target: MentionTarget | null;
}

/**
 * 把正文切成普通文字与“@昵称”片段。昵称按长度从长到短匹配，“@Bo”不会抢先匹配“@Bob”。
 * 只匹配 targets 中的成员；正文里的其他“@”保持为普通文字。
 */
export function mentionSegments(content: string, targets: readonly MentionTarget[]): MentionSegment[] {
  const candidates = targets.filter(t => t.name).toSorted((a, b) => b.name.length - a.name.length);
  const out: MentionSegment[] = [];
  let text = "";
  let i = 0;
  while (i < content.length) {
    const target = content[i] === "@" ? candidates.find(t => content.startsWith("@" + t.name, i)) : undefined;
    if (!target) {
      text += content[i];
      i += 1;
      continue;
    }
    if (text) out.push({ text, target: null });
    text = "";
    out.push({ text: "@" + target.name, target });
    i += target.name.length + 1;
  }
  if (text) out.push({ text, target: null });
  return out;
}

/** 发送时提交的 mentions：正文中出现“@昵称”的成员，去重，最多 MENTIONS_MAX 个。 */
export function mentionedIds(content: string, members: readonly MentionTarget[]): string[] {
  const ids: string[] = [];
  for (const segment of mentionSegments(content, members)) {
    if (segment.target && !ids.includes(segment.target.id)) ids.push(segment.target.id);
  }
  return ids.slice(0, MENTIONS_MAX);
}

/**
 * 光标前正在输入的“@关键词”：从最近的“@”到光标之间没有空白，返回“@”的位置与关键词；否则为 null。
 * 关键词超过 20 个字符时不再当作提及（多半是普通文字或邮箱）。
 */
export function mentionQuery(text: string, cursor: number): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  const query = before.slice(at + 1);
  if (/\s/.test(query) || query.length > 20) return null;
  return { start: at, query };
}
