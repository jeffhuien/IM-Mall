import { vi } from "vitest";

export type FakeRequest = {
  path: string;
  /** 查询参数。 */
  query: Record<string, string>;
  method: string;
  authorization: string | null;
  contentType: string | null;
  /** 请求体按 JSON 解析后的结果；没有请求体时为 null。 */
  json: Record<string, unknown> | null;
};

type Handler = (request: FakeRequest) => Response | Promise<Response>;

/** 测试用的 API 根地址。axios 的 fetch 适配器会构造 Request，Node 中要求绝对地址。 */
const BASE = "http://api.test/api";

/**
 * 每个测试重新加载一次包：令牌保存在模块变量里，重新加载才能回到初始状态。
 * 返回加载好的包（api）、记录下来的请求、内存中的 refresh token 存储和 onSessionExpired 的 mock。
 */
export async function setup(handler: Handler, refreshToken: string | null = "refresh-0") {
  vi.resetModules();
  const api = await import("../src");

  const requests: FakeRequest[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = input instanceof Request ? input : new Request(input, init);
    const body = await raw.text();
    const url = new URL(raw.url);
    const request: FakeRequest = {
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      method: raw.method,
      authorization: raw.headers.get("Authorization"),
      contentType: raw.headers.get("Content-Type"),
      json: body ? (JSON.parse(body) as Record<string, unknown>) : null,
    };
    requests.push(request);
    return handler(request);
  };

  const storage = {
    value: refreshToken,
    load: async () => storage.value,
    save: async (token: string) => {
      storage.value = token;
    },
    clear: async () => {
      storage.value = null;
    },
  };
  const onSessionExpired = vi.fn();
  api.setupApi({ baseUrl: BASE, tokenStorage: storage, onSessionExpired, fetch: fetch as typeof globalThis.fetch });

  const refreshes = () => requests.filter(request => request.path === REFRESH).length;
  return { api, requests, storage, onSessionExpired, refreshes };
}

/** 成功的统一响应结构。 */
export function okResponse(data: unknown = null): Response {
  return Response.json({ code: 0, data, msg: "ok", requestId: "req-ok" });
}

/** 失败的统一响应结构；HTTP 状态码由错误码前三位推出。 */
export function errorResponse(code: number, data: unknown = null): Response {
  return Response.json({ code, data, msg: "msg-" + code, requestId: "req-" + code }, { status: Math.floor(code / 1000) });
}

export function tokenResponse(n: number, expiresIn = 900): Response {
  return okResponse({ accessToken: "access-" + n, tokenType: "Bearer", expiresIn, refreshToken: "refresh-" + n });
}

/** 正常的后端：登录、注册、刷新都签发递增的令牌，/v1/users/me 返回 Alice。 */
export function healthyApi(): Handler {
  let issued = 0;
  return request => {
    if (request.path === LOGIN || request.path === REGISTER || request.path === REFRESH) return tokenResponse(++issued);
    if (request.path === ME) return okResponse(ALICE);
    return okResponse();
  };
}

export const ALICE = { id: "01a1bf7e-7247-75b0-af5b-93a377af7f94", username: "alice", displayName: "Alice", email: null };
export const CAPTCHA = { id: "captcha-1", code: "abcd" };

export const LOGIN = "/api/v1/auth/login";
export const REGISTER = "/api/v1/auth/register";
export const REFRESH = "/api/v1/auth/refresh";
export const LOGOUT = "/api/v1/auth/logout";
export const ME = "/api/v1/users/me";
