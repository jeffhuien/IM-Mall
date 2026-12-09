import { ApiError, ErrorCode } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import { describeError, describeFriendError, describeLoginError, initialOfName, isConflict } from "../src/errors";

const apiError = (code: number, data: unknown = null) => new ApiError(Math.floor(code / 1000), code, "msg-" + code, data, "abcdef123456");

describe("describeLoginError", () => {
  it("限流：按 retryAfter 换算分钟", () => {
    expect(describeLoginError(apiError(ErrorCode.AUTH_LOGIN_RATE_LIMITED, { retryAfter: 61 }))).toBe("尝试次数过多，请 2 分钟后再试");
  });

  it("账号不存在", () => {
    expect(describeLoginError(apiError(ErrorCode.AUTH_ACCOUNT_NOT_FOUND))).toBe("账号不存在，请检查用户名或邮箱");
  });

  it("其他错误显示服务端的提示；网络错误显示通用提示", () => {
    expect(describeLoginError(apiError(ErrorCode.AUTH_BAD_CREDENTIALS))).toBe("msg-" + ErrorCode.AUTH_BAD_CREDENTIALS);
    expect(describeLoginError(new Error("Network Error"))).toBe("无法连接服务器，请稍后重试");
  });
});

describe("describeError", () => {
  it("5xx 附上请求号前 8 位", () => {
    expect(describeError(apiError(ErrorCode.INTERNAL_ERROR))).toBe("msg-" + ErrorCode.INTERNAL_ERROR + "（请求号 abcdef12）");
  });
});

describe("initialOfName", () => {
  it("取首字并大写，空名字显示问号", () => {
    expect(initialOfName(" alice")).toBe("A");
    expect(initialOfName("")).toBe("?");
  });
});

describe("describeFriendError", () => {
  it("429000：附上多久后可以再次申请（向上取整到小时）", () => {
    expect(describeFriendError(apiError(ErrorCode.TOO_MANY_REQUESTS, { retryAfter: 3601 }))).toBe("msg-429000（约 2 小时后可以再次申请）");
  });

  it("429000 没有 retryAfter、其他错误：显示服务端的提示；网络错误显示通用提示", () => {
    expect(describeFriendError(apiError(ErrorCode.TOO_MANY_REQUESTS))).toBe("msg-429000");
    expect(describeFriendError(apiError(ErrorCode.CONFLICT))).toBe("msg-409000");
    expect(describeFriendError(new Error("断网"))).toBe("无法连接服务器，请稍后重试");
  });
});

describe("isConflict", () => {
  it("只有 409000 算", () => {
    expect(isConflict(apiError(ErrorCode.CONFLICT))).toBe(true);
    expect(isConflict(apiError(ErrorCode.FORBIDDEN))).toBe(false);
    expect(isConflict(new Error("x"))).toBe(false);
  });
});
