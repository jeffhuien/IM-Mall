// 好友接口（docs/design/P1-03 第 5 节）。
import { del, get, patch, post } from "../http";
import type { components } from "../schema";
import type { FriendRequest, FriendRequestDecision, FriendRequestDirection, FriendRequestPage } from "../types";

type Schemas = components["schemas"];

export const listFriends = async () => (await get<Schemas["ListData_Friend_"]>("/v1/friends")).rows;

/** 本来就不是好友时同样成功。 */
export const removeFriend = async (userId: string) => {
  await del<null>("/v1/friends/" + encodeURIComponent(userId));
};

/** 最新的在前；cursor 为上一页的 nextCursor，首页不传。 */
export const listFriendRequests = (params: { direction: FriendRequestDirection; cursor?: string | null; limit?: number }) =>
  get<FriendRequestPage>("/v1/friend-requests", { params: { ...params, cursor: params.cursor ?? undefined } });

/** 收到的待处理申请数。 */
export const pendingRequestCount = async () => (await get<Schemas["PendingCount"]>("/v1/friend-requests/pending-count")).count;

/** 对方已向自己申请时直接成为好友，返回的 status 为 accepted。 */
export const sendFriendRequest = (toUserId: string, message: string) => post<FriendRequest>("/v1/friend-requests", { toUserId, message });

export const handleFriendRequest = (requestId: string, status: FriendRequestDecision) => patch<FriendRequest>("/v1/friend-requests/" + encodeURIComponent(requestId), { status });
