// 用户接口（docs/design/P1-01、P1-03）。
import { get, patch } from "../http";
import type { CurrentUser, ProfileInput, UserSearchPage } from "../types";

export const getMe = () => get<CurrentUser>("/v1/users/me");

/** 修改自己的资料（P1 只有昵称）。 */
export const updateMe = (input: ProfileInput) => patch<CurrentUser>("/v1/users/me", input);

/** 昵称模糊匹配或用户名精确匹配，页码分页。未传的分页参数使用服务端默认值。 */
export const searchUsers = (params: { keyword: string; page?: number; pageSize?: number }) => get<UserSearchPage>("/v1/users", { params });
