// 接口类型来自 FastAPI OpenAPI：启动 apps/server 后执行 `pnpm gen:api-client`，生成 schema.d.ts；
// 错误码常量由后端枚举生成到 error-codes.ts。两者都不在前端手写。
export type { components, paths } from "./schema";
export { ErrorCode } from "./error-codes";
export type {
  Ack,
  ClientEventPayloads,
  ConversationEvent,
  ConversationEventName,
  ConversationEventPayloads,
  FriendEvent,
  FriendEventName,
  FriendEventPayloads,
  RealtimeErrorPayload,
  SendMessageEvent,
  ServerEventName,
  ServerEventPayloads,
} from "./events";

/** 统一响应结构，与 docs/engineering/接口规范.md 第 3 节、apps/server/app/core/responses.py 保持一致。 */
export type ApiEnvelope<T = unknown> = {
  code: number;
  data: T | null;
  msg: string;
  requestId: string;
};
