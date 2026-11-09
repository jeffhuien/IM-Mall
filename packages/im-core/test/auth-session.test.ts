import { ErrorCode } from "@im-mall/api-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthExpiredError, createAuthSession, NetworkError } from "../src";
import { ALICE, errorResponse, type FakeRequest, fakeFetch, LOGIN, LOGOUT, ME, REGISTER, memoryTokenStore, okResponse, REFRESH, tokenResponse, BASE } from "./helpers";

function setup(handler: (request: FakeRequest) => Response | Promise<Response>, refreshToken: string | null = "refresh-0") {
  const { fetch, requests } = fakeFetch(handler);
  const tokenStore = memoryTokenStore(refreshToken);
  const auth = createAuthSession({ baseUrl: BASE, tokenStore, fetch });
  const listener = vi.fn();
  auth.subscribe(listener);
  return { auth, tokenStore, requests, listener };
}

/** 正常的后端：登录和刷新签发递增令牌，/v1/users/me 返回 Alice。 */
function healthyApi() {
  let issued = 0;
  return (request: FakeRequest) => {
    if (request.path === LOGIN || request.path === REGISTER || request.path === REFRESH) return tokenResponse(++issued);
    if (request.path === ME) return okResponse(ALICE);
    return okResponse();
  };
}

const rejectRefresh = () => errorResponse(ErrorCode.AUTH_REFRESH_TOKEN_INVALID);
const CAPTCHA = { id: "captcha-1", code: "abcd" };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("refresh", () => {
  it("refresh token 被拒绝 → 清空 TokenStore、状态变为 anonymous、通知订阅者", async () => {
    let sessionRevoked = false;
    const api = healthyApi();
    const { auth, tokenStore, listener } = setup(request => (sessionRevoked && request.path === REFRESH ? rejectRefresh() : api(request)));
    await auth.restore();
    expect(auth.getSnapshot().status).toBe("authenticated");
    listener.mockClear();
    sessionRevoked = true;

    await expect(auth.refresh()).rejects.toBeInstanceOf(AuthExpiredError);
    expect(tokenStore.value).toBeNull();
    expect(auth.getSnapshot()).toEqual({ status: "anonymous", user: null });
    expect(listener).toHaveBeenCalledOnce();
  });

  it("其他错误码（如 500）不清除令牌", async () => {
    const { auth, tokenStore } = setup(() => errorResponse(ErrorCode.INTERNAL_ERROR));

    await expect(auth.refresh()).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
    expect(tokenStore.value).toBe("refresh-0");
  });

  it("restore 时 refresh token 被拒绝也会通知订阅者", async () => {
    const { auth, tokenStore, listener } = setup(rejectRefresh);

    await auth.restore();

    expect(tokenStore.value).toBeNull();
    expect(auth.getSnapshot()).toEqual({ status: "anonymous", user: null });
    expect(listener).toHaveBeenCalled();
  });

  it("网络错误 → 保留 TokenStore，状态不变", async () => {
    const { auth, tokenStore } = setup(healthyApi());
    await auth.login("alice", "im-mall-demo", CAPTCHA);
    const before = auth.getSnapshot();
    const { fetch } = fakeFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    const offline = createAuthSession({ baseUrl: BASE, tokenStore, fetch });

    await expect(offline.refresh()).rejects.toBeInstanceOf(NetworkError);
    expect(tokenStore.value).toBe("refresh-1");
    expect(auth.getSnapshot()).toBe(before);
  });

  it("并发调用共享同一次刷新请求，以 JSON 提交 refreshToken", async () => {
    const { auth, requests } = setup(healthyApi());

    const tokens = await Promise.all([auth.refresh(), auth.refresh(), auth.refresh()]);

    expect(tokens).toEqual(["access-1", "access-1", "access-1"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ path: REFRESH, method: "POST", contentType: "application/json", json: { refreshToken: "refresh-0" } });
  });

  it("没有 refresh token 时抛 AuthExpiredError", async () => {
    const { auth, requests } = setup(healthyApi(), null);

    await expect(auth.getAccessToken()).rejects.toBeInstanceOf(AuthExpiredError);
    expect(requests).toHaveLength(0);
  });

  it("退出期间完成的刷新不会把令牌写回", async () => {
    let releaseRefresh!: () => void;
    const { auth, tokenStore } = setup(request => {
      if (request.path === REFRESH) return new Promise<Response>(resolve => (releaseRefresh = () => resolve(tokenResponse(9))));
      return okResponse();
    });

    const pending = auth.refresh();
    await vi.waitFor(() => expect(releaseRefresh).toBeTypeOf("function"));
    await auth.logout();
    releaseRefresh();

    await expect(pending).rejects.toBeInstanceOf(AuthExpiredError);
    expect(tokenStore.value).toBeNull();
  });
});

describe("getAccessToken", () => {
  it("距过期超过 30 秒时复用内存中的令牌，否则刷新", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { auth, requests } = setup(healthyApi());

    expect(await auth.getAccessToken()).toBe("access-1");
    now.mockReturnValue(1_000_000 + 869_000);
    expect(await auth.getAccessToken()).toBe("access-1");
    now.mockReturnValue(1_000_000 + 871_000);
    expect(await auth.getAccessToken()).toBe("access-2");
    expect(requests).toHaveLength(2);
  });
});

describe("restore", () => {
  it("无令牌 → anonymous，不发请求", async () => {
    const { auth, requests } = setup(healthyApi(), null);
    expect(auth.getSnapshot().status).toBe("restoring");

    await auth.restore();

    expect(auth.getSnapshot()).toEqual({ status: "anonymous", user: null });
    expect(requests).toHaveLength(0);
  });

  it("有令牌 → 刷新并获取用户 → authenticated", async () => {
    const { auth, tokenStore, requests } = setup(healthyApi());

    await auth.restore();

    expect(auth.getSnapshot()).toEqual({ status: "authenticated", user: ALICE });
    expect(tokenStore.value).toBe("refresh-1");
    expect(requests.map(request => request.path)).toEqual([REFRESH, ME]);
    expect(requests[1]!.authorization).toBe("Bearer access-1");
  });

  it("TokenStore 读取失败（如浏览器禁用存储）→ anonymous，不抛错", async () => {
    const tokenStore = memoryTokenStore("refresh-0");
    tokenStore.load = () => Promise.reject(new Error("SecurityError"));
    const { fetch, requests } = fakeFetch(healthyApi());
    const auth = createAuthSession({ baseUrl: BASE, tokenStore, fetch });

    await expect(auth.restore()).resolves.toBeUndefined();
    expect(auth.getSnapshot()).toEqual({ status: "anonymous", user: null });
    expect(requests).toHaveLength(0);
  });

  it("网络错误 → anonymous，但保留令牌供下次加载重试", async () => {
    const { auth, tokenStore } = setup(() => {
      throw new TypeError("Failed to fetch");
    });

    await auth.restore();

    expect(auth.getSnapshot().status).toBe("anonymous");
    expect(tokenStore.value).toBe("refresh-0");
  });
});

describe("login", () => {
  it("以 JSON 提交用户名、密码和图形验证码，保存 refresh token 并进入 authenticated", async () => {
    const { auth, tokenStore, requests, listener } = setup(healthyApi(), null);

    await auth.login("alice", "im-mall-demo", CAPTCHA);

    expect(requests[0]).toMatchObject({ path: LOGIN, method: "POST", contentType: "application/json", json: { username: "alice", password: "im-mall-demo", captcha: CAPTCHA } });
    expect(tokenStore.value).toBe("refresh-1");
    expect(auth.getSnapshot()).toEqual({ status: "authenticated", user: ALICE });
    expect(listener).toHaveBeenCalled();
    expect(await auth.getAccessToken()).toBe("access-1");
  });

  it("失败时抛出带错误码的 ApiError", async () => {
    const { auth, tokenStore } = setup(() => errorResponse(ErrorCode.AUTH_BAD_CREDENTIALS), null);

    await expect(auth.login("alice", "wrong", CAPTCHA)).rejects.toMatchObject({ status: 400, code: ErrorCode.AUTH_BAD_CREDENTIALS });
    expect(tokenStore.value).toBeNull();
  });
});

describe("register", () => {
  const input = { username: "alice", email: "alice@example.com", code: "123456", password: "secret-123" };

  it("以 JSON 提交注册信息，成功后与登录一样进入 authenticated", async () => {
    const { auth, tokenStore, requests } = setup(healthyApi(), null);

    await auth.register(input);

    expect(requests[0]).toMatchObject({ path: REGISTER, method: "POST", json: input });
    expect(requests[0]?.authorization).toBeNull();
    expect(tokenStore.value).toBe("refresh-1");
    expect(auth.getSnapshot()).toEqual({ status: "authenticated", user: ALICE });
  });

  it("失败时抛出 ApiError，保持未登录", async () => {
    const { auth, tokenStore } = setup(() => errorResponse(ErrorCode.AUTH_EMAIL_CODE_INVALID), null);

    await expect(auth.register(input)).rejects.toMatchObject({ status: 400, code: ErrorCode.AUTH_EMAIL_CODE_INVALID });
    expect(tokenStore.value).toBeNull();
    expect(auth.getSnapshot().status).not.toBe("authenticated");
  });
});

describe("updateProfile", () => {
  it("PATCH /v1/users/me 带 access token，成功后更新快照中的 displayName 并通知订阅者", async () => {
    const api = healthyApi();
    const { auth, requests, listener } = setup(request => (request.path === ME && request.method === "PATCH" ? okResponse({ ...ALICE, displayName: request.json!.displayName }) : api(request)), null);
    await auth.login("alice", "im-mall-demo", CAPTCHA);
    listener.mockClear();

    await expect(auth.updateProfile({ displayName: "小爱" })).resolves.toMatchObject({ displayName: "小爱" });

    expect(requests.at(-1)).toMatchObject({ path: ME, method: "PATCH", authorization: "Bearer access-1", json: { displayName: "小爱" } });
    expect(auth.getSnapshot()).toEqual({ status: "authenticated", user: { ...ALICE, displayName: "小爱" } });
    expect(listener).toHaveBeenCalledOnce();
  });

  it("401 时刷新令牌后重试一次", async () => {
    const api = healthyApi();
    let rejected = false;
    const { auth, requests } = setup(request => {
      if (request.path === ME && request.method === "PATCH") {
        if (!rejected) {
          rejected = true;
          return errorResponse(ErrorCode.TOKEN_EXPIRED);
        }
        return okResponse({ ...ALICE, displayName: "小爱" });
      }
      return api(request);
    }, null);
    await auth.login("alice", "im-mall-demo", CAPTCHA);

    await auth.updateProfile({ displayName: "小爱" });

    expect(requests.at(-1)).toMatchObject({ method: "PATCH", authorization: "Bearer access-2" });
    expect(auth.getSnapshot().user?.displayName).toBe("小爱");
  });

  it("校验失败时抛出 ApiError，快照不变", async () => {
    const api = healthyApi();
    const { auth } = setup(request => (request.method === "PATCH" ? errorResponse(ErrorCode.VALIDATION_FAILED) : api(request)), null);
    await auth.login("alice", "im-mall-demo", CAPTCHA);
    const before = auth.getSnapshot();

    await expect(auth.updateProfile({ displayName: "" })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(auth.getSnapshot()).toBe(before);
  });
});

describe("logout", () => {
  it("调用退出接口并清空本地状态", async () => {
    const { auth, tokenStore, requests } = setup(healthyApi(), null);
    await auth.login("alice", "im-mall-demo", CAPTCHA);

    await auth.logout();

    expect(requests.find(request => request.path === LOGOUT)).toMatchObject({ method: "POST", json: { refreshToken: "refresh-1" } });
    expect(tokenStore.value).toBeNull();
    expect(auth.getSnapshot()).toEqual({ status: "anonymous", user: null });
  });

  it("接口失败时仍清空本地状态", async () => {
    const api = healthyApi();
    const { auth, tokenStore } = setup(request => {
      if (request.path === LOGOUT) throw new TypeError("Failed to fetch");
      return api(request);
    }, null);
    await auth.login("alice", "im-mall-demo", CAPTCHA);

    await expect(auth.logout()).resolves.toBeUndefined();
    expect(tokenStore.value).toBeNull();
    expect(auth.getSnapshot().status).toBe("anonymous");
    await expect(auth.getAccessToken()).rejects.toBeInstanceOf(AuthExpiredError);
  });
});

describe("getSnapshot", () => {
  it("状态不变时返回同一个引用，变化时返回新对象", async () => {
    const { auth } = setup(healthyApi(), null);
    const initial = auth.getSnapshot();
    expect(auth.getSnapshot()).toBe(initial);

    await auth.restore();
    const anonymous = auth.getSnapshot();
    expect(anonymous).not.toBe(initial);

    await auth.logout();
    expect(auth.getSnapshot()).toBe(anonymous);
  });
});
