// 服务端经实时连接推送的事件（docs/design/P1-03 第 6 节）。OpenAPI 不覆盖 Socket.IO 事件（PRD 5.2），
// 事件名与载荷在这里手写维护，载荷字段引用生成的 REST 类型，与接口返回的结构一致。
import type { components } from "./schema";

type FriendRequest = components["schemas"]["FriendRequestOut"];
type Friend = components["schemas"]["Friend"];

export interface FriendEventPayloads {
  /** 收到新的好友申请；接收方为申请的接收人。 */
  "friend.request.created": FriendRequest;
  /** 自己发出的申请被通过；friend 是从申请人角度看的新好友。 */
  "friend.request.accepted": { request: FriendRequest; friend: Friend };
}

export type FriendEventName = keyof FriendEventPayloads;

/** 按事件名区分的联合类型：`switch (event.event)` 后 data 自动收窄。 */
export type FriendEvent = { [K in FriendEventName]: { event: K; data: FriendEventPayloads[K] } }[FriendEventName];
