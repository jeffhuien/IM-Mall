import { ApiError, ErrorCode } from "@im-mall/api-client";
import { describe, expect, it, vi } from "vitest";
import { fieldErrorsOf, normalize, retryAfterOf, validators } from "../src/register";

vi.stubGlobal("__DEV__", false); // 测试按生产构建的规则校验（图形验证码必填）

const apiError = (code: number, data: unknown = null) => new ApiError(Math.floor(code / 1000), code, "msg-" + code, data, "req");

describe("validators（与 Web 端 register.vue 的规则一致）", () => {
  it("用户名：3–32 位小写字母、数字或下划线", () => {
    expect(validators.username("")).toBe("请输入用户名");
    expect(validators.username("ab")).toBe("用户名需为 3–32 位");
    expect(validators.username("a".repeat(33))).toBe("用户名需为 3–32 位");
    expect(validators.username("Alice")).toBe("用户名只能包含小写字母、数字或下划线");
    expect(validators.username("alice_2026")).toBe("");
  });

  it("邮箱", () => {
    expect(validators.email("  ")).toBe("请输入邮箱");
    expect(validators.email("alice")).toBe("请输入正确的邮箱地址");
    expect(validators.email(" a@b.com ")).toBe("");
  });

  it("图形验证码：必填且为 4 位", () => {
    expect(validators.captcha("")).toBe("请输入图形验证码");
    expect(validators.captcha("AB")).toBe("图形验证码为 4 位字符");
    expect(validators.captcha("ABCD")).toBe("");
  });

  it("邮箱验证码：6 位数字", () => {
    expect(validators.code("")).toBe("请输入邮箱验证码");
    expect(validators.code("123")).toBe("邮箱验证码为 6 位数字");
    expect(validators.code("123456")).toBe("");
  });

  it("密码：5–20 位", () => {
    expect(validators.password("")).toBe("请输入密码");
    expect(validators.password("1234")).toBe("密码需为 5–20 位");
    expect(validators.password("1".repeat(21))).toBe("密码需为 5–20 位");
    expect(validators.password("12345")).toBe("");
  });
});

describe("normalize", () => {
  it("用户名小写、图形验证码大写、邮箱验证码只留 6 位数字", () => {
    expect(normalize.username("Alice")).toBe("alice");
    expect(normalize.captcha("ab1c")).toBe("AB1C");
    expect(normalize.code("12a34-56789")).toBe("123456");
  });
});

describe("fieldErrorsOf", () => {
  it("用户名已占用、邮箱已注册、验证码错误：标在对应输入框，文案用服务端的", () => {
    expect(fieldErrorsOf(apiError(ErrorCode.AUTH_USERNAME_TAKEN))).toEqual({ username: "msg-" + ErrorCode.AUTH_USERNAME_TAKEN });
    expect(fieldErrorsOf(apiError(ErrorCode.AUTH_EMAIL_TAKEN))).toEqual({ email: "msg-" + ErrorCode.AUTH_EMAIL_TAKEN });
    expect(fieldErrorsOf(apiError(ErrorCode.AUTH_EMAIL_CODE_INVALID))).toEqual({ code: "msg-" + ErrorCode.AUTH_EMAIL_CODE_INVALID });
    expect(fieldErrorsOf(apiError(ErrorCode.AUTH_CAPTCHA_INVALID))).toEqual({ captcha: "msg-" + ErrorCode.AUTH_CAPTCHA_INVALID });
  });

  it("参数校验失败：按 data.fields 标注，嵌套字段标在顶层字段下，未知字段忽略", () => {
    const error = apiError(ErrorCode.VALIDATION_FAILED, {
      fields: [
        { field: "captcha.code", msg: "验证码不能为空" },
        { field: "password", msg: "密码太短" },
        { field: "other", msg: "忽略" },
      ],
    });
    expect(fieldErrorsOf(error)).toEqual({ captcha: "验证码不能为空", password: "密码太短" });
  });

  it("对应不到字段的错误和网络错误：返回空对象", () => {
    expect(fieldErrorsOf(apiError(ErrorCode.INTERNAL_ERROR))).toEqual({});
    expect(fieldErrorsOf(new Error("Network Error"))).toEqual({});
  });
});

describe("retryAfterOf", () => {
  it("发送验证码限流时取服务端返回的等待秒数", () => {
    expect(retryAfterOf(apiError(ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED, { retryAfter: 42 }))).toBe(42);
    expect(retryAfterOf(apiError(ErrorCode.AUTH_EMAIL_TAKEN, { retryAfter: 42 }))).toBeUndefined();
  });
});
