import { afterEach, describe, expect, it, vi } from "vitest";
import { safeRedirectPath } from "../src/composables/navigation";
import { tokenStorage as sessionTokenStore } from "../src/platform";

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("safeRedirectPath", () => {
  it.each(["/", "/chat", "/chat?id=1#top"])("接受站内路径 %s", path => {
    expect(safeRedirectPath(path)).toBe(path);
  });

  it.each(["//evil.example", "/\\evil.example", "https://evil.example", "chat", "", undefined, ["/chat"]])("拒绝 %j 并回到首页", value => {
    expect(safeRedirectPath(value)).toBe("/");
  });
});

describe("tokenStorage（sessionStorage）", () => {
  it("在 sessionStorage 中读写和清除 refresh token", async () => {
    await expect(sessionTokenStore.load()).resolves.toBeNull();

    await sessionTokenStore.save("refresh-1");
    expect(sessionStorage.getItem("im-mall.refresh_token")).toBe("refresh-1");
    await expect(sessionTokenStore.load()).resolves.toBe("refresh-1");

    await sessionTokenStore.clear();
    await expect(sessionTokenStore.load()).resolves.toBeNull();
  });

  it("存储不可用时当作没有令牌，读写都不抛错", async () => {
    const denied = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(denied);

    await expect(sessionTokenStore.load()).resolves.toBeNull();
    await expect(sessionTokenStore.save("refresh-1")).resolves.toBeUndefined();
    await expect(sessionTokenStore.clear()).resolves.toBeUndefined();
  });
});
