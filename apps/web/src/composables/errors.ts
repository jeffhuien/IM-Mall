import { ApiError, AuthExpiredError, ErrorCode } from "@im-mall/api-client";

/**
 * 把请求错误转为可展示的提示（接口规范第 10 节）：默认显示服务端的 msg；
 * 参数校验失败时显示 data.fields 中各字段的 msg（接口规范 5.3 节），顶层 msg 只是笼统的“参数校验失败”；
 * 5xx 附上请求号前 8 位，用户反馈后可按前缀在服务端日志中搜索 request_id。
 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === ErrorCode.VALIDATION_FAILED) {
      const fields = (error.data as { fields?: { msg: string }[] } | null)?.fields ?? [];
      const detail = [...new Set(fields.map(item => item.msg).filter(Boolean))].join("；");
      if (detail) return detail;
    }
    if (error.status >= 500 && error.requestId) return error.message + "（请求号 " + error.requestId.slice(0, 8) + "）";
    return error.message;
  }
  if (error instanceof AuthExpiredError) return error.message;
  return "无法连接服务器，请稍后重试";
}

/** 发送好友申请过于频繁时附上 retryAfter 换算的小时数，其余交给通用的 describeError。 */
export function describeFriendError(error: unknown): string {
  if (error instanceof ApiError && error.code === ErrorCode.TOO_MANY_REQUESTS) {
    const retryAfter = (error.data as { retryAfter?: number } | null)?.retryAfter;
    if (retryAfter) return error.message + "（约 " + Math.ceil(retryAfter / 3600) + " 小时后可以再次申请）";
  }
  return describeError(error);
}

/** 409000：本地状态与服务端不一致（已是好友、已处理等），调用方应重新加载当前列表。 */
export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === ErrorCode.CONFLICT;
}
