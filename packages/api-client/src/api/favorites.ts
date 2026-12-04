// 收藏接口（docs/design/F01-01）：只操作当前用户自己的收藏，别人的一律按不存在处理（404000）。
import { del, get, patch, post, put } from "../http";
import type { components } from "../schema";
import type { Favorite, FavoriteNoteInput, FavoritePage, FavoriteQuery, FavoriteSummary, FavoriteTag } from "../types";

type Schemas = components["schemas"];

const one = (id: string) => "/v1/favorites/" + encodeURIComponent(id);

/** 最新的在前；cursor 为上一页的 nextCursor，首页不传。 */
export const listFavorites = (query: FavoriteQuery = {}) => get<FavoritePage>("/v1/favorites", { params: { ...query, cursor: query.cursor ?? undefined, q: query.q || undefined } });

/** 各类型数量、标签及使用数、已用容量与上限。 */
export const getFavoriteSummary = () => get<FavoriteSummary>("/v1/favorites/summary");

/** 详情；图片、文件的地址重新签发。原消息已撤回时 content、file 为 null。 */
export const getFavorite = (id: string) => get<Favorite>(one(id));

/** 收藏一条消息；已收藏时抛 ApiError（409000，msg 为“已收藏”）。 */
export const favoriteMessage = (messageId: string, tagId?: string | null) => post<Favorite>("/v1/favorites", { messageId, tagId: tagId ?? null });

export const createNote = (input: FavoriteNoteInput) => post<Favorite>("/v1/favorites/notes", input);

/** 只有笔记可以编辑；title 为空时取正文第一行。 */
export const updateNote = (id: string, input: Schemas["UpdateNote"]) => patch<Favorite>(one(id), input);

/** 覆盖这些收藏的标签，tagId 为 null 时清除；返回实际修改数。 */
export const setFavoriteTag = async (ids: string[], tagId: string | null) => (await put<Schemas["AffectedCount"]>("/v1/favorites/tag", { ids, tagId })).count;

/** 打开详情、复制、下载、查看原图时调用，用于“最近使用”排序。 */
export const markFavoriteUsed = async (id: string) => {
  await post<null>(one(id) + "/use");
};

/** 批量删除（最多 100 项），返回实际删除数；不影响原消息和原文件。 */
export const deleteFavorites = async (ids: string[]) => (await post<Schemas["AffectedCount"]>("/v1/favorites/batch-delete", { ids })).count;

export const deleteFavorite = async (id: string) => {
  await del<null>(one(id));
};

// ---- 标签 ----

export const listFavoriteTags = async () => (await get<Schemas["ListData_FavoriteTagOut_"]>("/v1/favorite-tags")).rows;

/** 同名（不区分大小写）或数量已达上限时抛 ApiError（409000）。 */
export const createFavoriteTag = (name: string) => post<FavoriteTag>("/v1/favorite-tags", { name });

/** 用到它的收藏变为无标签。 */
export const deleteFavoriteTag = async (id: string) => {
  await del<null>("/v1/favorite-tags/" + encodeURIComponent(id));
};
