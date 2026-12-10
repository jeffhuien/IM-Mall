import { describe, expect, it, vi } from "vitest";
import { ErrorCode } from "../src/error-codes";
import { ALICE, CAPTCHA, errorResponse, healthyApi, ME, okResponse, REFRESH, setup, tokenResponse } from "./helpers";

describe("请求与统一响应结构", () => {
  it("在路径前加 baseUrl，并返回统一响应结构中的 data", async () => {
    const { api, requests } = await setup(() => okResponse({ status: "ok" }));

    await expect(api.get<{ status: string }>("/health", { skipAuth: true })).resolves.toEqual({ status: "ok" });
    expect(requests[0]!.path).toBe("/api/health");
  });

  it("code 不为 0 时抛出带 status、code、msg、data、requestId 的 ApiError", async () => {
    const fields = [{ field: "title", msg: "不能为空" }];
    const { api } = await setup(() => errorResponse(ErrorCode.VALIDATION_FAILED, { fields }));

    const error = await api.post("/v1/conversations", {}, { skipAuth: true }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(api.ApiError);
    expect(error).toMatchObject({ status: 422, code: ErrorCode.VALIDATION_FAILED, message: "msg-422000", data: { fields }, requestId: "req-422000" });
  });

  it("响应不是统一结构时按 HTTP 状态码兜底", async () => {
    const { api } = await setup(() => new Response("Bad Gateway", { status: 502 }));

    await expect(api.get("/health", { skipAuth: true })).rejects.toMatchObject({ status: 502, code: 502000, requestId: null });
  });

  it("2xx 但不是统一结构时视为服务端错误", async () => {
    const { api } = await setup(() => Response.json({ status: "ok" }));

    await expect(api.get("/health", { skipAuth: true })).rejects.toMatchObject({ status: 200, code: ErrorCode.INTERNAL_ERROR });
  });

  it("没有拿到响应时抛 NetworkError", async () => {
    const { api } = await setup(() => {
      throw new TypeError("Failed to fetch");
    });

    await expect(api.get("/health", { skipAuth: true })).rejects.toBeInstanceOf(api.NetworkError);
  });

  it("默认附加 Bearer，skipAuth 时不附加", async () => {
    const { api, requests } = await setup(request => (request.path === REFRESH ? tokenResponse(1) : okResponse(ALICE)));

    await api.getMe();
    await api.get("/health", { skipAuth: true });

    expect(requests.find(request => request.path === "/api/v1/users/me")!.authorization).toBe("Bearer access-1");
    expect(requests.find(request => request.path === "/api/health")!.authorization).toBeNull();
  });

  it("接口函数按约定的路径和参数发请求", async () => {
    const { api, requests } = await setup(request => (request.path === REFRESH ? tokenResponse(1) : okResponse({ rows: [], nextCursor: null, hasMore: false })));

    await api.listMessages("c-1", { after: 3, limit: 100 });
    await api.sendFriendRequest("u-2", "你好");

    expect(requests[1]).toMatchObject({ method: "GET", path: "/api/v1/conversations/c-1/messages", query: { after: "3", limit: "100" } });
    expect(requests[2]).toMatchObject({ method: "POST", path: "/api/v1/friend-requests", contentType: "application/json", json: { toUserId: "u-2", message: "你好" } });
  });
});

describe("401：刷新令牌后重试一次", () => {
  it("3 个并发请求同时 401 时只刷新 1 次，并都用新令牌重试成功", async () => {
    let issued = 0;
    const { api, refreshes } = await setup(request => {
      if (request.path === REFRESH) return tokenResponse(++issued);
      // 服务端只认第二次签发的令牌，模拟内存中的令牌已被服务端拒绝。
      return request.authorization === "Bearer access-2" ? okResponse({ ok: request.path }) : errorResponse(ErrorCode.TOKEN_INVALID);
    });
    await api.getAccessToken();

    const results = await Promise.all(["/v1/a", "/v1/b", "/v1/c"].map(path => api.get(path)));

    expect(results).toEqual([{ ok: "/api/v1/a" }, { ok: "/api/v1/b" }, { ok: "/api/v1/c" }]);
    expect(refreshes()).toBe(2); // 1 次预热 + 并发 401 后的 1 次
  });

  it("重试后仍然 401 → 登录失效：抛 AuthExpiredError、清除令牌、调用 onSessionExpired", async () => {
    const { api, storage, onSessionExpired, refreshes } = await setup(request => (request.path === REFRESH ? tokenResponse(1) : errorResponse(ErrorCode.TOKEN_INVALID)));
    await api.getAccessToken();

    await expect(api.getMe()).rejects.toBeInstanceOf(api.AuthExpiredError);
    expect(refreshes()).toBe(2); // 预热 1 次 + 401 后 1 次，不会无限刷新
    expect(storage.value).toBeNull();
    expect(onSessionExpired).toHaveBeenCalledOnce();
  });

  it("刷新时网络错误 → 原样抛出 NetworkError，不算登录失效", async () => {
    let refreshCalls = 0;
    const { api, storage, onSessionExpired } = await setup(request => {
      if (request.path === REFRESH) {
        if (++refreshCalls > 1) throw new TypeError("Failed to fetch");
        return tokenResponse(1);
      }
      return errorResponse(ErrorCode.TOKEN_INVALID);
    });
    await api.getAccessToken();

    await expect(api.getMe()).rejects.toBeInstanceOf(api.NetworkError);
    expect(storage.value).toBe("refresh-1");
    expect(onSessionExpired).not.toHaveBeenCalled();
  });
});

describe("logRequests", () => {
  it("打印方法、路径、状态码和返回内容；含密码、令牌的接口不打印内容", async () => {
    const { api } = await setup(healthyApi());
    const log = vi.fn();
    api.logRequests(log);

    await api.login("alice", "secret-password", CAPTCHA);

    expect(log.mock.calls).toEqual([
      ["[api] POST /v1/auth/login → 200", "（内容不打印）"],
      ["[api] GET /v1/users/me → 200", { code: 0, data: ALICE, msg: "ok", requestId: "req-ok" }],
    ]);
  });

  it("失败的请求也打印，错误照常抛出", async () => {
    const { api } = await setup(request => (request.path === ME ? errorResponse(ErrorCode.INTERNAL_ERROR) : tokenResponse(1)));
    const log = vi.fn();
    api.logRequests(log);

    await expect(api.get("/v1/users/me")).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });

    expect(log).toHaveBeenLastCalledWith("[api] GET /v1/users/me → 500", expect.objectContaining({ code: ErrorCode.INTERNAL_ERROR }));
  });
});
