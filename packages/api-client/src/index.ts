// 接口类型来自 FastAPI OpenAPI：启动 apps/server 后执行 `pnpm --filter @im-mall/api-client generate`，
// 生成 schema.d.ts，不在前端手写重复的接口结构。
export type { components, paths } from "./schema";

/** 与 apps/server/app/core/errors.py 的统一错误结构保持一致。 */
export type ApiErrorBody = {
  error?: {
    code?: string;
    message?: string;
  };
};
