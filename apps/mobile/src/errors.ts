// 对应 apps/web/src/composables/errors.ts 的 describeError，和 apps/web/src/pages/login.vue 的 describeLoginError。
import { ApiError, AuthExpiredError, ErrorCode } from "@im-mall/api-client";

/**
 * 把请求错误转为可展示的提示（接口规范第 10 节）：默认显示服务端的 msg；
 * 参数校验失败时显示 data.fields 中各字段的 msg；5xx 附上请求号前 8 位。
 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === ErrorCode.VALIDATION_FAILED) {
      const fields = (error.data as { fields?: { msg: string }[] } | null)?.fields ?? [];
      const detail = [...new Set(fields.map(item => item.msg).filter(Boolean))].join("；");
      if (detail) return detail;
    }
    if (error.status >= 500 && error.requestId) return `${error.message}（请求号 ${error.requestId.slice(0, 8)}）`;
    return error.message;
  }
  if (error instanceof AuthExpiredError) return error.message;
  return "无法连接服务器，请稍后重试";
}

/** 登录失败的原因：限流时按 retryAfter 提示等待时间；账号不存在时提示检查账号（登录页在提示后附注册入口）。 */
export function describeLoginError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === ErrorCode.AUTH_LOGIN_RATE_LIMITED) {
      const retryAfter = (error.data as { retryAfter?: number } | null)?.retryAfter;
      if (retryAfter) return `尝试次数过多，请 ${Math.ceil(retryAfter / 60)} 分钟后再试`;
    }
    if (error.code === ErrorCode.AUTH_ACCOUNT_NOT_FOUND) return "账号不存在，请检查用户名或邮箱";
  }
  return describeError(error);
}

/** 头像上的首字（按码点取，表情符号不会被截成乱码）；对应 apps/web/src/composables/chat.ts 的 initialOfName。 */
export function initialOfName(name: string): string {
  return ([...name.trim()][0] ?? "?").toUpperCase();
}
