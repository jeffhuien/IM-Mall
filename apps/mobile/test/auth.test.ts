import { beforeEach, describe, expect, it, vi } from "vitest";

// expo-secure-store 是原生模块，测试里换成内存实现；令牌是否被清除就看这里。
const secure = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void secure.set(key, value),
  deleteItemAsync: async (key: string) => void secure.delete(key),
}));

// AsyncStorage 是原生模块，测试里换成内存实现；草稿是否被清除就看这里。
const disk = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => disk.get(key) ?? null,
    setItem: async (key: string, value: string) => void disk.set(key, value),
    removeItem: async (key: string) => void disk.delete(key),
  },
}));

import { setupApi } from "@im-mall/api-client";
import { registerStoreReset, tokenStorage, userCache } from "../src/platform";
import { useAuthStore } from "../src/stores/auth";

const ALICE = { id: "01a1bf7e-7247-75b0-af5b-93a377af7f94", username: "alice", displayName: "Alice", email: null, avatarUrl: null };

const ok = (data: unknown) => Response.json({ code: 0, data, msg: "ok", requestId: "req" });

/** 假的后端：登录、刷新签发令牌，/users/me 返回 Alice，其余成功。记录收到的请求路径与请求体。 */
const requests: { path: string; json: unknown }[] = [];
let offline = false;
const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  if (offline) throw new TypeError("Network request failed");
  const request = new Request(input, init);
  const body = await request.text();
  const path = new URL(request.url).pathname;
  requests.push({ path, json: body ? JSON.parse(body) : null });
  if (path.endsWith("/auth/login") || path.endsWith("/auth/register") || path.endsWith("/auth/refresh"))
    return ok({ accessToken: "access", tokenType: "Bearer", expiresIn: 900, refreshToken: "refresh-new" });
  if (path.endsWith("/users/me")) return ok(ALICE);
  return ok(null);
};

const onSessionExpired = vi.fn();
setupApi({ baseUrl: "http://api.test/api", tokenStorage, onSessionExpired, fetch: fakeFetch as typeof fetch });

// 模拟一个后续 issue 新增的 store，验证退出时会被重置。
const otherStore = { value: "有数据" };
const resetOtherStore = vi.fn(() => {
  otherStore.value = "";
});
registerStoreReset(resetOtherStore);

beforeEach(() => {
  secure.clear();
  disk.clear();
  requests.length = 0;
  offline = false;
  otherStore.value = "有数据";
  resetOtherStore.mockClear();
  useAuthStore.setState({ status: "restoring", user: null });
});

describe("login", () => {
  it("登录成功：状态变为 authenticated，refresh token 存进 SecureStore", async () => {
    await useAuthStore.getState().login("alice", "pw", undefined);

    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", user: ALICE });
    expect(await tokenStorage.load()).toBe("refresh-new");
  });
});

describe("register", () => {
  it("注册成功：直接处于登录状态，refresh token 存进 SecureStore，请求体带上注册信息", async () => {
    const input = { username: "alice", email: "alice@example.com", code: "123456", password: "pw123" };
    await useAuthStore.getState().register(input);

    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", user: ALICE });
    expect(await tokenStorage.load()).toBe("refresh-new");
    expect(requests.find(r => r.path.endsWith("/auth/register"))?.json).toEqual(input);
  });
});

describe("restore", () => {
  it("有 refresh token：恢复为已登录", async () => {
    await tokenStorage.save("refresh-old");

    await useAuthStore.getState().restore();

    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", user: ALICE });
  });

  it("没有 refresh token：变为未登录，不发任何请求", async () => {
    await useAuthStore.getState().restore();

    expect(useAuthStore.getState()).toMatchObject({ status: "anonymous", user: null });
    expect(requests).toEqual([]);
  });

  it("登录过（本机有用户资料）：服务端还没返回就已登录，返回后更新资料", async () => {
    await useAuthStore.getState().login("alice", "pw", undefined);
    await userCache.save({ ...ALICE, displayName: "旧昵称" });
    useAuthStore.setState({ status: "restoring" });
    const seen: string[] = [];
    const unsubscribe = useAuthStore.subscribe(state => seen.push(`${state.status}:${state.user?.displayName}`));

    await useAuthStore.getState().restore();
    unsubscribe();

    expect(seen).toEqual(["authenticated:旧昵称", "authenticated:Alice"]);
    expect(await userCache.load()).toEqual(ALICE);
  });

  it("本机有用户资料但网络不通：留在应用里，令牌保留", async () => {
    await tokenStorage.save("refresh-old");
    await userCache.save(ALICE);
    offline = true;

    await useAuthStore.getState().restore();

    expect(useAuthStore.getState()).toMatchObject({ status: "authenticated", user: ALICE });
    expect(await tokenStorage.load()).toBe("refresh-old");
  });

  it("退出登录后本机的用户资料一起清掉", async () => {
    await useAuthStore.getState().login("alice", "pw", undefined);
    expect(await userCache.load()).toEqual(ALICE);

    await useAuthStore.getState().logout();

    expect(await userCache.load()).toBeNull();
  });
});

describe("logout（退出流程）", () => {
  it("令牌被清除、通知服务端作废、各 store 重置、回到未登录", async () => {
    await useAuthStore.getState().login("alice", "pw", undefined);

    await useAuthStore.getState().logout();

    expect(await tokenStorage.load()).toBeNull();
    expect(secure.size).toBe(0);
    expect(requests.find(r => r.path.endsWith("/auth/logout"))?.json).toEqual({ refreshToken: "refresh-new" });
    expect(resetOtherStore).toHaveBeenCalledOnce();
    expect(otherStore.value).toBe("");
    expect(useAuthStore.getState()).toMatchObject({ status: "anonymous", user: null });
  });
});

describe("草稿与退出", () => {
  it("主动退出：清掉本机上这个用户的草稿；登录过期只重置内存，不清存储", async () => {
    const { useDraftsStore } = await import("../src/stores/drafts");
    await useAuthStore.getState().login("alice", "pw", undefined);
    await useDraftsStore.getState().load(ALICE.id);
    useDraftsStore.getState().set("c1", "没发完");
    expect(disk.has(`imMall.drafts.${ALICE.id}`)).toBe(true);

    useAuthStore.getState().sessionExpired();
    expect(useDraftsStore.getState().get("c1")).toBe("");
    expect(disk.has(`imMall.drafts.${ALICE.id}`)).toBe(true);

    await useAuthStore.getState().login("alice", "pw", undefined);
    await useDraftsStore.getState().load(ALICE.id);
    expect(useDraftsStore.getState().get("c1")).toBe("没发完");
    await useAuthStore.getState().logout();
    expect(useDraftsStore.getState().get("c1")).toBe("");
    expect(disk.has(`imMall.drafts.${ALICE.id}`)).toBe(false);
  });
});

describe("sessionExpired（令牌失效）", () => {
  it("已登录时走同一个退出流程：各 store 重置、回到未登录", async () => {
    await useAuthStore.getState().login("alice", "pw", undefined);

    useAuthStore.getState().sessionExpired();

    expect(resetOtherStore).toHaveBeenCalledOnce();
    expect(useAuthStore.getState()).toMatchObject({ status: "anonymous", user: null });
  });

  it("启动恢复期间失效只改状态，不重置 store", () => {
    useAuthStore.getState().sessionExpired();

    expect(resetOtherStore).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe("anonymous");
  });
});
