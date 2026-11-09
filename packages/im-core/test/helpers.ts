import { vi } from "vitest";
import type { TokenStore } from "../src";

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

/** 测试用的 API 根地址。axios 的 fetch 适配器会构造 Request，Node 中要求绝对地址。 */
export const BASE = "http://api.test/api";

/** 注入用的假 fetch：把请求整理成 FakeRequest 交给 handler，并记录全部调用。 */
export function fakeFetch(handler: (request: FakeRequest) => Response | Promise<Response>) {
  const requests: FakeRequest[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = input instanceof Request ? input : new Request(input, init);
    const body = await raw.text();
    const request: FakeRequest = {
      path: new URL(raw.url).pathname,
      query: Object.fromEntries(new URL(raw.url).searchParams),
      method: raw.method,
      authorization: raw.headers.get("Authorization"),
      contentType: raw.headers.get("Content-Type"),
      json: body ? (JSON.parse(body) as Record<string, unknown>) : null,
    };
    requests.push(request);
    return handler(request);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

export function memoryTokenStore(initial: string | null = null): TokenStore & { value: string | null } {
  return {
    value: initial,
    async load() {
      return this.value;
    },
    async save(refreshToken) {
      this.value = refreshToken;
    },
    async clear() {
      this.value = null;
    },
  };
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

export const ALICE = { id: "01a1bf7e-7247-75b0-af5b-93a377af7f94", username: "alice", displayName: "Alice", email: null };

export const LOGIN = "/api/v1/auth/login";
export const REGISTER = "/api/v1/auth/register";
export const REFRESH = "/api/v1/auth/refresh";
export const LOGOUT = "/api/v1/auth/logout";
export const ME = "/api/v1/users/me";
