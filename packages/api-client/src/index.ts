// Web、桌面端、移动端共用的接口层，纯 TypeScript，不依赖 Vue 或 React（docs/engineering/前端架构方案.md）。
//
// - schema.d.ts、error-codes.ts：从后端生成，不手写（pnpm gen:api-client、pnpm gen:error-codes）。
// - events.ts：Socket.IO 事件类型，OpenAPI 不覆盖，手写维护。
// - auth.ts：setupApi、登录、令牌；http.ts：axios 实例与请求函数；api/：按模块划分的接口函数。
export type { components, paths } from "./schema";
export { ErrorCode } from "./error-codes";
export type * from "./events";
export type * from "./types";
export { ApiError, AuthExpiredError, NetworkError } from "./errors";
export { type ApiEnvelope, del, get, logRequests, patch, post, put, request } from "./http";
export { createCaptcha, getAccessToken, listDemoAccounts, login, logout, refresh, register, restore, sendEmailCode, setupApi, type TokenStorage } from "./auth";
export * from "./api/users";
export * from "./api/friends";
export * from "./api/conversations";
export * from "./api/integrations";
export * from "./api/files";
export * from "./api/notifications";
export * from "./api/ai";
export * from "./api/favorites";
