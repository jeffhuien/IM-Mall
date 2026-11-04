import { ApiError, AuthExpiredError } from "@im-mall/im-core";
import { describe, expect, it } from "vitest";
import { describeError } from "../src/composables/errors";

describe("describeError", () => {
  it("4xx 直接显示服务端的 msg", () => {
    expect(describeError(new ApiError(400, 400100, "用户名或密码错误", null, "9f1c2b0e4d6a4b7e"))).toBe("用户名或密码错误");
  });

  it("5xx 附上请求号前 8 位", () => {
    expect(describeError(new ApiError(500, 500000, "服务器繁忙，请稍后重试", null, "9f1c2b0e4d6a4b7e"))).toBe("服务器繁忙，请稍后重试（请求号 9f1c2b0e）");
  });

  it("没有请求号（如反向代理的错误页）时只显示提示", () => {
    expect(describeError(new ApiError(502, 502000, "请求失败：502"))).toBe("请求失败：502");
  });

  it("登录失效与网络错误", () => {
    expect(describeError(new AuthExpiredError())).toBe("登录已失效，请重新登录");
    expect(describeError(new TypeError("Failed to fetch"))).toBe("无法连接服务器，请稍后重试");
  });
});
