import { ApiError, AuthExpiredError } from "@im-mall/im-core";

/**
 * 把请求错误转为可展示的提示（接口规范第 10 节）：默认显示服务端的 msg；
 * 5xx 附上请求号前 8 位，用户反馈后可按前缀在服务端日志中搜索 request_id。
 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status >= 500 && error.requestId) return error.message + "（请求号 " + error.requestId.slice(0, 8) + "）";
    return error.message;
  }
  if (error instanceof AuthExpiredError) return error.message;
  return "无法连接服务器，请稍后重试";
}
