import { ErrorCode } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import { ApiError, AuthExpiredError, createAuthSession, createHttpClient, NetworkError } from "../src";
import { ALICE, errorResponse, type FakeRequest, fakeFetch, memoryTokenStore, okResponse, REFRESH, tokenResponse, BASE } from "./helpers";

function setup(handler: (request: FakeRequest) => Response | Promise<Response>, refreshToken: string | null = "refresh-0") {
  const { fetch, requests } = fakeFetch(handler);
  const tokenStore = memoryTokenStore(refreshToken);
  const auth = createAuthSession({ baseUrl: BASE, tokenStore, fetch });
  const http = createHttpClient({ baseUrl: BASE, auth, fetch });
  const refreshes = () => requests.filter(request => request.path === REFRESH).length;
  return { http, auth, tokenStore, requests, refreshes };
}

describe("request", () => {
  it("在路径前加 baseUrl，并返回统一响应结构中的 data", async () => {
    const { http, requests } = setup(() => okResponse({ status: "ok" }));

    await expect(http.get<{ status: string }>("/health", { skipAuth: true })).resolves.toEqual({ status: "ok" });
    expect(requests[0]!.path).toBe("/api/health");
  });

  it("code 不为 0 时抛出带 status、code、msg、data、requestId 的 ApiError", async () => {
    const fields = [{ field: "title", msg: "不能为空" }];
    const { http } = setup(() => errorResponse(ErrorCode.VALIDATION_FAILED, { fields }));

    const error = await http.post("/v1/conversations", {}, { skipAuth: true }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 422, code: ErrorCode.VALIDATION_FAILED, message: "msg-422000", data: { fields }, requestId: "req-422000" });
  });

  it("响应不是统一结构时按 HTTP 状态码兜底", async () => {
    const { http } = setup(() => new Response("Bad Gateway", { status: 502 }));

    await expect(http.get("/health", { skipAuth: true })).rejects.toMatchObject({ status: 502, code: 502000, requestId: null });
  });

  it("2xx 但不是统一结构时视为服务端错误", async () => {
    const { http } = setup(() => Response.json({ status: "ok" }));

    await expect(http.get("/health", { skipAuth: true })).rejects.toMatchObject({ status: 200, code: ErrorCode.INTERNAL_ERROR });
  });

  it("默认附加 Bearer，skipAuth 时不附加", async () => {
    const { http, requests } = setup(request => (request.path === REFRESH ? tokenResponse(1) : okResponse(ALICE)));

    await http.get("/v1/users/me");
    await http.get("/health", { skipAuth: true });

    expect(requests.find(request => request.path === "/api/v1/users/me")!.authorization).toBe("Bearer access-1");
    expect(requests.find(request => request.path === "/api/health")!.authorization).toBeNull();
  });

  it("对象请求体按 JSON 发送", async () => {
    const { http, requests } = setup(() => okResponse());

    await http.post("/v1/things", { a: 1 }, { skipAuth: true });

    expect(requests[0]!.contentType).toBe("application/json");
    expect(requests[0]!.json).toEqual({ a: 1 });
  });
});

describe("401 统一规则", () => {
  it("3 个并发请求同时 401 时只刷新 1 次，并都用新令牌重试成功", async () => {
    let issued = 0;
    const { http, auth, refreshes } = setup(request => {
      if (request.path === REFRESH) return tokenResponse(++issued);
      // 服务端只认第二次签发的令牌，模拟内存中的令牌已被服务端拒绝。
      return request.authorization === "Bearer access-2" ? okResponse({ ok: request.path }) : errorResponse(ErrorCode.TOKEN_INVALID);
    });
    await auth.getAccessToken();

    const results = await Promise.all(["/v1/a", "/v1/b", "/v1/c"].map(path => http.get(path)));

    expect(results).toEqual([{ ok: "/api/v1/a" }, { ok: "/api/v1/b" }, { ok: "/api/v1/c" }]);
    expect(refreshes()).toBe(2); // 1 次预热 + 并发 401 后的 1 次
  });

  it("重试后仍然 401 → 抛 AuthExpiredError，不发生第二次刷新", async () => {
    const { http, auth, refreshes } = setup(request => (request.path === REFRESH ? tokenResponse(1) : errorResponse(ErrorCode.TOKEN_INVALID)));
    await auth.getAccessToken();

    await expect(http.get("/v1/users/me")).rejects.toBeInstanceOf(AuthExpiredError);
    expect(refreshes()).toBe(2); // 预热 1 次 + 401 后 1 次
  });

  it("刷新成功后，新令牌在重试请求发出前已写入 TokenStore", async () => {
    let issued = 0;
    let storedDuringRetry: string | null = null;
    const { http, auth, tokenStore } = setup(request => {
      if (request.path === REFRESH) return tokenResponse(++issued);
      if (request.authorization === "Bearer access-1") return errorResponse(ErrorCode.TOKEN_EXPIRED);
      storedDuringRetry = tokenStore.value;
      return okResponse(ALICE);
    });
    await auth.getAccessToken();

    await http.get("/v1/users/me");

    expect(storedDuringRetry).toBe("refresh-2");
  });

  it("刷新时网络错误 → 原样抛出，不转为 AuthExpiredError", async () => {
    let refreshCalls = 0;
    const { http, auth } = setup(request => {
      if (request.path === REFRESH) {
        if (++refreshCalls > 1) throw new TypeError("Failed to fetch");
        return tokenResponse(1);
      }
      return errorResponse(ErrorCode.TOKEN_INVALID);
    });
    await auth.getAccessToken();

    await expect(http.get("/v1/users/me")).rejects.toBeInstanceOf(NetworkError);
  });
});
