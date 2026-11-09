import type { components } from "@im-mall/api-client";
import type { HttpClient } from "../http/client";

type Schemas = components["schemas"];

export type UserBrief = Schemas["UserBrief"];
export type UserSearchResult = Schemas["UserSearchResult"];
/** 当前用户与对方的关系：none、friend、request_sent、request_received。 */
export type Relation = UserSearchResult["relation"];
export type Friend = Schemas["Friend"];
export type FriendRequest = Schemas["FriendRequestOut"];
export type FriendRequestStatus = Schemas["FriendRequestStatus"];
/** 处理申请时可以设置的状态。 */
export type FriendRequestDecision = Schemas["HandleFriendRequest"]["status"];
export type UserSearchPage = Schemas["PageData_UserSearchResult_"];
export type FriendRequestPage = Schemas["CursorData_FriendRequestOut_"];
export type FriendRequestDirection = "received" | "sent";

/** 好友相关接口（docs/design/P1-03 第 5 节）：只做类型化的 HTTP 调用，不保存状态。 */
export interface FriendsApi {
  /** 昵称模糊匹配或用户名精确匹配，页码分页。 */
  searchUsers(params: { keyword: string; page?: number; pageSize?: number }): Promise<UserSearchPage>;
  listFriends(): Promise<Friend[]>;
  /** 本来就不是好友时同样成功。 */
  removeFriend(userId: string): Promise<void>;
  /** 最新的在前；cursor 为上一页的 nextCursor，首页不传。 */
  listRequests(params: { direction: FriendRequestDirection; cursor?: string | null; limit?: number }): Promise<FriendRequestPage>;
  /** 收到的待处理申请数。 */
  pendingCount(): Promise<number>;
  /** 对方已向自己申请时直接成为好友，返回的 status 为 accepted。 */
  sendRequest(toUserId: string, message: string): Promise<FriendRequest>;
  handleRequest(requestId: string, status: FriendRequestDecision): Promise<FriendRequest>;
}

export function createFriendsApi(http: HttpClient): FriendsApi {
  return {
    // axios 省略值为 undefined 的查询参数，未传的分页参数使用服务端默认值。
    searchUsers: ({ keyword, page, pageSize }) => http.get<UserSearchPage>("/v1/users", { params: { keyword, page, pageSize } }),
    listFriends: async () => (await http.get<Schemas["ListData_Friend_"]>("/v1/friends")).rows,
    removeFriend: async userId => {
      await http.delete<null>("/v1/friends/" + encodeURIComponent(userId));
    },
    listRequests: ({ direction, cursor, limit }) => http.get<FriendRequestPage>("/v1/friend-requests", { params: { direction, cursor: cursor ?? undefined, limit } }),
    pendingCount: async () => (await http.get<Schemas["PendingCount"]>("/v1/friend-requests/pending-count")).count,
    sendRequest: (toUserId, message) => http.post<FriendRequest>("/v1/friend-requests", { toUserId, message }),
    handleRequest: (requestId, status) => http.patch<FriendRequest>("/v1/friend-requests/" + encodeURIComponent(requestId), { status }),
  };
}
