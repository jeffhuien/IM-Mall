// 各端共享的客户端核心，不依赖任何平台全局对象（window、document、Web Storage 等）。
// 平台相关的部分（如 TokenStore 的持久化方式）由各端注入。
export type { AuthSession, AuthSnapshot, AuthStatus, CaptchaAnswer, CurrentUser, ProfileInput, RegisterInput } from "./auth/session";
export { createAuthSession } from "./auth/session";
export type { TokenStore } from "./auth/token-store";
export { createHttpClient } from "./http/client";
export type { RequestConfig } from "./http/api";
export type { HttpClient } from "./http/client";
export { ApiError, AuthExpiredError, NetworkError } from "./http/errors";
export type {
  Friend,
  FriendRequest,
  FriendRequestDecision,
  FriendRequestDirection,
  FriendRequestPage,
  FriendRequestStatus,
  FriendsApi,
  Relation,
  UserBrief,
  UserSearchPage,
  UserSearchResult,
} from "./friends/api";
export { createFriendsApi } from "./friends/api";
export type { FriendSnapshot, FriendStore } from "./friends/store";
export { createFriendStore } from "./friends/store";
export type { ConversationDetail, ConversationsApi, ConversationSummary, Message, MessagePage, MessagePreview } from "./conversations/api";
export { createConversationsApi } from "./conversations/api";
export type { ConversationSnapshot, ConversationStore } from "./conversations/store";
export { createConversationStore } from "./conversations/store";
export type { MessageStore, MessageStoreOptions, MessagesSnapshot, PendingMessage } from "./conversations/messages";
export { createMessageStore } from "./conversations/messages";
export type { RealtimeConnection, RealtimeSnapshot, RealtimeStatus, ServerEventHandlers } from "./realtime/connection";
export { createRealtimeConnection } from "./realtime/connection";
export { wireRealtime } from "./realtime/wire";
