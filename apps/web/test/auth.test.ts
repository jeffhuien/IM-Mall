import { afterEach, describe, expect, it } from "vitest";
import { safeRedirectPath } from "../src/composables/useAuth";
import { sessionTokenStore } from "../src/platform/token-store";

afterEach(() => {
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

describe("sessionTokenStore", () => {
  it("在 sessionStorage 中读写和清除 refresh token", async () => {
    await expect(sessionTokenStore.load()).resolves.toBeNull();

    await sessionTokenStore.save("refresh-1");
    expect(sessionStorage.getItem("im-mall.refresh_token")).toBe("refresh-1");
    await expect(sessionTokenStore.load()).resolves.toBe("refresh-1");

    await sessionTokenStore.clear();
    await expect(sessionTokenStore.load()).resolves.toBeNull();
  });
});
