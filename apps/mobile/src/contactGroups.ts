// 联系人按首字母分组（A–Z，其余归到 #）。中文名用 pinyin-pro 取拼音首字母。
import type { Friend } from "@im-mall/api-client";
import { pinyin } from "pinyin-pro";

export type FriendSection = { letter: string; friends: Friend[] };

/** 名字首字的字母：英文直接取，中文取拼音首字母，其余（数字、符号、表情）为 #。 */
export function letterOf(name: string): string {
  const first = [...name.trim()][0] ?? "";
  const letter = (/[a-z]/i.test(first) ? first : pinyin(first, { pattern: "first", toneType: "none" })).charAt(0).toUpperCase();
  return /^[A-Z]$/.test(letter) ? letter : "#";
}

/** 排序用的键：中文转拼音，英文不变；不依赖 localeCompare（Hermes 上的行为不确定）。 */
const sortKey = (name: string) => pinyin(name, { toneType: "none", separator: "" }).toLowerCase();

/** 按字母分组：字母从 A 到 Z，# 排最后；同一组内按名字排。 */
export function groupFriends(friends: Friend[]): FriendSection[] {
  const byLetter = new Map<string, Friend[]>();
  for (const friend of friends) {
    const letter = letterOf(friend.displayName);
    byLetter.set(letter, [...(byLetter.get(letter) ?? []), friend]);
  }
  return [...byLetter]
    .toSorted(([a], [b]) => (a === "#" ? 1 : b === "#" ? -1 : a < b ? -1 : 1))
    .map(([letter, list]) => ({ letter, friends: list.toSorted((a, b) => (sortKey(a.displayName) < sortKey(b.displayName) ? -1 : 1)) }));
}
