// 好友申请的展示规则，对应 apps/web/src/pages/friends.vue 的 statusOf、relationOf。
import type { FriendRequest, UserSearchResult } from "@im-mall/api-client";

/** 申请在“新的朋友”里的一行：dir 为 received 表示别人发给我的。 */
export type RequestRow = { request: FriendRequest; dir: "received" | "sent" };

/** 申请的状态文字（被拒绝为红色）；收到的待处理申请显示“拒绝 / 同意”按钮，不用这里的文字。 */
export function statusOf(row: RequestRow): { label: string; danger?: boolean } {
  const { status } = row.request;
  if (status === "pending") return { label: "等待验证" };
  if (status === "accepted") return { label: "已同意" };
  return { label: row.dir === "received" ? "已拒绝" : "对方已拒绝", danger: true };
}

/** 收到的和发出的合在一起，按时间从新到旧。 */
export function sortRequests(rows: RequestRow[]): RequestRow[] {
  return rows.toSorted((a, b) => b.request.createdAt.localeCompare(a.request.createdAt));
}

/** 申请里的另一方：收到的是申请人，发出的是对方。 */
export function otherOf(row: RequestRow) {
  return row.dir === "received" ? row.request.requester : row.request.addressee;
}

export type RelationView = "friend" | "sent" | "incoming" | "none";

/**
 * 搜索结果与自己的关系：已是好友（好友列表里有）优先，其次本页刚操作过的结果（overrides），最后用服务端返回的关系。
 * 服务端的 relation 取值是 friend / request_sent / request_received / none。
 */
export function relationOf(user: UserSearchResult, friendIds: ReadonlySet<string>, overrides: Readonly<Record<string, RelationView>>): RelationView {
  if (friendIds.has(user.id)) return "friend";
  const override = overrides[user.id];
  if (override) return override;
  if (user.relation === "friend") return "friend";
  if (user.relation === "request_sent") return "sent";
  if (user.relation === "request_received") return "incoming";
  return "none";
}
