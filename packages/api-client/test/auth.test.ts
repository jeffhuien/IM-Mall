import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorCode } from "../src/error-codes";
import { ALICE, CAPTCHA, errorResponse, healthyApi, LOGIN, LOGOUT, ME, okResponse, REFRESH, REGISTER, setup } from "./helpers";

const rejectRefresh = () => errorResponse(ErrorCode.AUTH_REFRESH_TOKEN_INVALID);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("refresh", () => {
  it("并发调用共用同一次刷新请求，以 JSON 提交 refreshToken，并保存新的 refresh token", async () => {
    const { api, requests, storage } = await setup(healthyApi());

    const tokens = await Promise.all([api.refresh(), api.refresh(), api.refresh()]);

    expect(tokens).toEqual(["access-1", "access-1", "access-1"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ path: REFRESH, method: "POST", contentType: "application/json", json: { refreshToken: "refresh-0" } });
    expect(storage.value).toBe("refresh-1");
  });

  it("refresh token 被拒绝 → 清除令牌、调用 onSessionExpired、抛 AuthExpiredError", async () => {
    const { api, storage, onSessionExpired } = await setup(rejectRefresh);

    await expect(api.refresh()).rejects.toBeInstanceOf(api.AuthExpiredError);
    expect(storage.value).toBeNull();
    expect(onSessionExpired).toHaveBeenCalledOnce();
  });

  it("其他错误码（如 500）不清除令牌", async () => {
    const { api, storage, onSessionExpired } = await setup(() => errorResponse(ErrorCode.INTERNAL_ERROR));

    await expect(api.refresh()).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
    expect(storage.value).toBe("refresh-0");
    expect(onSessionExpired).not.toHaveBeenCalled();
  });

  it("没有 refresh token 时抛 AuthExpiredError，不发请求", async () => {
    const { api, requests } = await setup(healthyApi(), null);

    await expect(api.getAccessToken()).rejects.toBeInstanceOf(api.AuthExpiredError);
    expect(requests).toHaveLength(0);
  });
});

describe("getAccessToken", () => {
  it("距过期超过 30 秒时复用内存中的令牌，否则刷新", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { api, requests } = await setup(healthyApi());

    expect(await api.getAccessToken()).toBe("access-1");
    now.mockReturnValue(1_000_000 + 869_000);
    expect(await api.getAccessToken()).toBe("access-1");
    now.mockReturnValue(1_000_000 + 871_000);
    expect(await api.getAccessToken()).toBe("access-2");
    expect(requests).toHaveLength(2);
  });
});

describe("restore", () => {
  it("没有 refresh token → 返回 null，不发请求", async () => {
    const { api, requests } = await setup(healthyApi(), null);

    await expect(api.restore()).resolves.toBeNull();
    expect(requests).toHaveLength(0);
  });

  it("有 refresh token → 刷新并返回当前用户", async () => {
    const { api, storage, requests } = await setup(healthyApi());

    await expect(api.restore()).resolves.toEqual(ALICE);
    expect(storage.value).toBe("refresh-1");
    expect(requests.map(request => request.path)).toEqual([REFRESH, ME]);
    expect(requests[1]!.authorization).toBe("Bearer access-1");
  });

  it("refresh token 被拒绝 → 返回 null 并清除令牌", async () => {
    const { api, storage } = await setup(rejectRefresh);

    await expect(api.restore()).resolves.toBeNull();
    expect(storage.value).toBeNull();
  });

  it("网络错误 → 返回 null，但保留令牌供下次打开页面重试", async () => {
    const { api, storage } = await setup(() => {
      throw new TypeError("Failed to fetch");
    });

    await expect(api.restore()).resolves.toBeNull();
    expect(storage.value).toBe("refresh-0");
  });
});

describe("login / register", () => {
  it("login 以 JSON 提交用户名、密码和图形验证码，保存 refresh token 并返回当前用户", async () => {
    const { api, storage, requests } = await setup(healthyApi(), null);

    await expect(api.login("alice", "im-mall-demo", CAPTCHA)).resolves.toEqual(ALICE);

    expect(requests[0]).toMatchObject({ path: LOGIN, method: "POST", authorization: null, json: { username: "alice", password: "im-mall-demo", captcha: CAPTCHA } });
    expect(storage.value).toBe("refresh-1");
    expect(await api.getAccessToken()).toBe("access-1");
  });

  it("login 失败时抛出带错误码的 ApiError，不保存令牌", async () => {
    const { api, storage } = await setup(() => errorResponse(ErrorCode.AUTH_BAD_CREDENTIALS), null);

    await expect(api.login("alice", "wrong", CAPTCHA)).rejects.toMatchObject({ status: 400, code: ErrorCode.AUTH_BAD_CREDENTIALS });
    expect(storage.value).toBeNull();
  });

  it("register 成功后与登录一样保存令牌并返回当前用户", async () => {
    const input = { username: "alice", email: "alice@example.com", code: "123456", password: "secret-123" };
    const { api, storage, requests } = await setup(healthyApi(), null);

    await expect(api.register(input)).resolves.toEqual(ALICE);
    expect(requests[0]).toMatchObject({ path: REGISTER, method: "POST", authorization: null, json: input });
    expect(storage.value).toBe("refresh-1");
  });
});

describe("logout", () => {
  it("调用退出接口并清除令牌", async () => {
    const { api, storage, requests } = await setup(healthyApi(), null);
    await api.login("alice", "im-mall-demo", CAPTCHA);

    await api.logout();

    expect(requests.find(request => request.path === LOGOUT)).toMatchObject({ method: "POST", json: { refreshToken: "refresh-1" } });
    expect(storage.value).toBeNull();
    await expect(api.getAccessToken()).rejects.toBeInstanceOf(api.AuthExpiredError);
  });

  it("接口失败时仍清除令牌，不抛错", async () => {
    const backend = healthyApi();
    const { api, storage } = await setup(request => {
      if (request.path === LOGOUT) throw new TypeError("Failed to fetch");
      return backend(request);
    }, null);
    await api.login("alice", "im-mall-demo", CAPTCHA);

    await expect(api.logout()).resolves.toBeUndefined();
    expect(storage.value).toBeNull();
  });
});

describe("updateMe", () => {
  it("401 时刷新令牌后重试一次", async () => {
    const backend = healthyApi();
    let rejected = false;
    const { api, requests } = await setup(request => {
      if (request.path === ME && request.method === "PATCH") {
        if (!rejected) {
          rejected = true;
          return errorResponse(ErrorCode.TOKEN_EXPIRED);
        }
        return okResponse({ ...ALICE, displayName: "小爱" });
      }
      return backend(request);
    }, null);
    await api.login("alice", "im-mall-demo", CAPTCHA);

    await expect(api.updateMe({ displayName: "小爱" })).resolves.toMatchObject({ displayName: "小爱" });
    expect(requests.at(-1)).toMatchObject({ method: "PATCH", authorization: "Bearer access-2", json: { displayName: "小爱" } });
  });
});
