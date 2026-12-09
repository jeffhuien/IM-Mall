// 注册表单的校验与服务端错误归类，对应 apps/web/src/pages/register.vue 中的 rules、FIELD_OF_CODE 和 showFieldErrors。
import { ApiError, ErrorCode } from "@im-mall/api-client";

export type RegisterField = "username" | "email" | "captcha" | "code" | "password";

/** 输入规范化：用户名转小写，图形验证码转大写，邮箱验证码只留 6 位数字。 */
export const normalize = {
  username: (v: string) => v.toLowerCase(),
  captcha: (v: string) => v.toUpperCase(),
  code: (v: string) => v.replace(/\D/g, "").slice(0, 6),
};

/** 各字段的校验：返回错误文案，通过则返回空字符串。图形验证码在开发构建不校验（服务端 CAPTCHA_ENABLED=false）。 */
export const validators: Record<RegisterField, (value: string) => string> = {
  username: v => (!v ? "请输入用户名" : v.length < 3 || v.length > 32 ? "用户名需为 3–32 位" : /^[a-z0-9_]+$/.test(v) ? "" : "用户名只能包含小写字母、数字或下划线"),
  email: v => (!v.trim() ? "请输入邮箱" : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? "" : "请输入正确的邮箱地址"),
  captcha: v => (__DEV__ ? "" : !v.trim() ? "请输入图形验证码" : v.length !== 4 ? "图形验证码为 4 位字符" : ""),
  code: v => (!v ? "请输入邮箱验证码" : /^\d{6}$/.test(v) ? "" : "邮箱验证码为 6 位数字"),
  password: v => (!v ? "请输入密码" : v.length < 5 || v.length > 20 ? "密码需为 5–20 位" : ""),
};

/** 密码规则提示（与 validators.password 一致）。 */
export const passwordRuleOk = (password: string) => password.length >= 5 && password.length <= 20;

const FIELD_OF_CODE: Partial<Record<number, RegisterField>> = {
  [ErrorCode.AUTH_USERNAME_TAKEN]: "username",
  [ErrorCode.AUTH_EMAIL_TAKEN]: "email",
  [ErrorCode.AUTH_EMAIL_CODE_INVALID]: "code",
  [ErrorCode.AUTH_CAPTCHA_INVALID]: "captcha",
};
const FIELDS: readonly string[] = ["username", "email", "captcha", "code", "password"];

/** 能对应到输入框的服务端错误，返回「字段 → 文案」；对应不到时返回空对象，由调用方整体提示。 */
export function fieldErrorsOf(error: unknown): Partial<Record<RegisterField, string>> {
  if (!(error instanceof ApiError)) return {};
  const field = FIELD_OF_CODE[error.code];
  if (field) return { [field]: error.message };
  if (error.code !== ErrorCode.VALIDATION_FAILED) return {};
  const items = (error.data as { fields?: { field: string; msg: string }[] } | null)?.fields ?? [];
  const result: Partial<Record<RegisterField, string>> = {};
  for (const item of items) {
    // 嵌套字段（如 captcha.code）标在顶层字段下。
    const name = item.field.split(".")[0] ?? "";
    if (FIELDS.includes(name)) result[name as RegisterField] = item.msg;
  }
  return result;
}

/** 发送邮箱验证码被限流时，服务端返回需等待的秒数。 */
export function retryAfterOf(error: unknown): number | undefined {
  if (!(error instanceof ApiError) || error.code !== ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED) return undefined;
  return (error.data as { retryAfter?: number } | null)?.retryAfter;
}
