// 聊天界面共用的显示小工具：头像颜色、时间文案（docs/design/P1-04 7.4 节：按浏览器本地时区显示）。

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
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length]!;
}

/** 头像上的首字（按码点取，表情符号不会被截成乱码）。 */
export function initialOfName(name: string): string {
  return ([...name.trim()][0] ?? "?").toUpperCase();
}

const pad = (n: number) => String(n).padStart(2, "0");
const isSameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** “时:分”。 */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  return pad(date.getHours()) + ":" + pad(date.getMinutes());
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
