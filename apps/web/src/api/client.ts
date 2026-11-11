import {
  createAuthSession,
  createConversationsApi,
  createConversationStore,
  createFriendsApi,
  createFriendStore,
  createHttpClient,
  createMessageStore,
  createRealtimeConnection,
  wireRealtime,
} from "@im-mall/im-core";
import { sessionTokenStore } from "~/platform/token-store";

// 全应用唯一的登录态与 REST 出口（基于 axios，实现在 packages/im-core）：同源 /api（开发时由 Vite 代理），
// 默认携带 access token，401 时自动刷新令牌后重试一次，返回值为统一响应结构中的 data。
export const auth = createAuthSession({ baseUrl: "/api", tokenStore: sessionTokenStore });
export const http = createHttpClient({ baseUrl: "/api", auth });

// 好友接口与好友列表、待处理数的共享状态（docs/design/P1-03 7.1 节）。
export const friendsApi = createFriendsApi(http);
export const friendStore = createFriendStore(friendsApi);

// 实时连接、会话与消息状态（docs/design/P1-04 第 7 节）。Socket.IO 与 REST 同源，路径 /api/socket.io。
export const realtime = createRealtimeConnection({ url: location.origin, path: "/api/socket.io", auth });
export const conversationsApi = createConversationsApi(http);
export const conversationStore = createConversationStore(conversationsApi);
export const messageStore = createMessageStore(conversationsApi, {
  send: body => realtime.sendMessage(body),
  // 发送成功后更新会话列表的摘要；不再是好友时该会话改为不能发送。
  onSent: message => conversationStore.applyMessage(message),
  onForbidden: conversationId => conversationStore.setCanSend(conversationId, false),
});

// 登录后连接，事件分发到各 store；断线重连后按 seq 补齐。
wireRealtime({ realtime, auth, conversationStore, messageStore, friendStore });

// 退出登录或登录态失效时清空，同一标签页换账号登录后不会看到上一个用户的数据。
auth.subscribe(() => {
  if (auth.getSnapshot().status !== "authenticated") {
    friendStore.clear();
    conversationStore.clear();
    messageStore.clear();
  }
});

/**
 * 用法：
 *   http.get<CurrentUser>("/v1/users/me")
 *   http.post<ConversationDetail>("/v1/conversations", { type: "direct", userId })
 *   http.get("/v1/demo-accounts", { skipAuth: true })   // 公开接口不带令牌
 *   request<T>({ method: "PUT", url, data, params })     // 需要完整 axios 配置时
 */
export const request = http.request;
