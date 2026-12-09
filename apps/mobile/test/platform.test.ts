import { beforeEach, describe, expect, it, vi } from "vitest";

// expo-secure-store 是原生模块，测试里换成内存实现。
const store = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void store.set(key, value),
  deleteItemAsync: async (key: string) => void store.delete(key),
}));

import { apiBaseUrl, defaultApiUrl, realtimeEndpoint, resolveApiUrl, tokenStorage } from "../src/platform";

describe("resolveApiUrl", () => {
  it("没有设置或为空时用线上地址", () => {
    expect(resolveApiUrl(undefined)).toBe(defaultApiUrl);
    expect(resolveApiUrl("")).toBe(defaultApiUrl);
    expect(resolveApiUrl("  ")).toBe(defaultApiUrl);
  });

  it("去掉首尾空白和末尾的斜杠", () => {
    expect(resolveApiUrl(" http://192.168.1.5:8000/ ")).toBe("http://192.168.1.5:8000");
  });
});

describe("platform", () => {
  it("REST 在 /api 下，Socket.IO 用同一个后端和 /api/socket.io", () => {
    expect(apiBaseUrl).toBe(`${defaultApiUrl}/api`);
    expect(realtimeEndpoint).toEqual({ url: defaultApiUrl, path: "/api/socket.io" });
  });
});

describe("tokenStorage", () => {
  beforeEach(() => store.clear());

  it("没有令牌时 load 返回 null", async () => {
    expect(await tokenStorage.load()).toBeNull();
  });

  it("save 后 load 取到，clear 后取不到", async () => {
    await tokenStorage.save("refresh-token");
    expect(await tokenStorage.load()).toBe("refresh-token");
    await tokenStorage.clear();
    expect(await tokenStorage.load()).toBeNull();
  });
});
