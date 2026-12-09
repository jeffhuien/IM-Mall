// @提及的纯函数，对应 apps/web/src/composables/chat.ts 中的同名函数（规则见 docs/design/P3-03）。

/** 一条消息最多 @ 的成员数，与服务端相同。 */
export const MENTIONS_MAX = 20;

export type MentionTarget = { id: string; name: string };

/** 正文中的一段：普通文字，或匹配到的“@昵称”（target 为被提及的成员）。 */
export type MentionSegment = { text: string; target: MentionTarget | null };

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

type Candidate = { id: string; displayName: string; username: string };

/** 弹出的成员列表：除自己以外，昵称或用户名包含关键词（不区分大小写），按昵称排序。 */
export function mentionCandidates<T extends Candidate>(members: readonly T[], myId: string, query: string): T[] {
  const q = query.toLowerCase();
  return members
    .filter(m => m.id !== myId && (!q || m.displayName.toLowerCase().includes(q) || m.username.toLowerCase().includes(q)))
    .toSorted((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN"));
}
