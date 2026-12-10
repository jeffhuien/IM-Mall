// 收藏页用到的纯函数，对应 apps/web/src/pages/favorites.vue 中的同名逻辑。
import type { Favorite, FavoriteSummary, FavoriteType } from "@im-mall/api-client";
import { formatClock, formatDayLabel } from "./conversation";

export type FavoriteFilter = "all" | FavoriteType;

export const FAVORITE_TYPES: { value: FavoriteFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "note", label: "笔记" },
  { value: "text", label: "文字" },
  { value: "image", label: "图片" },
  { value: "file", label: "文件" },
  { value: "link", label: "链接" },
];

export const typeLabel = (type: FavoriteFilter) => FAVORITE_TYPES.find(item => item.value === type)?.label ?? "";

/** 分类上显示的数量；汇总还没加载到时为 0。 */
export function countOf(summary: FavoriteSummary | null, type: FavoriteFilter): number {
  if (type === "all") return summary?.total ?? 0;
  return summary?.types.find(item => item.type === type)?.count ?? 0;
}

export const canCopy = (item: Favorite) => !item.recalled && ["text", "note", "link"].includes(item.type);

/** 链接只允许 http、https（F01 PRD 3.4 节）。 */
export const safeUrl = (url: string | null) => (url && /^https?:\/\//i.test(url) ? url : null);

export const savedAtOf = (item: Favorite) => `${formatDayLabel(item.createdAt)} ${formatClock(item.createdAt)}`;
