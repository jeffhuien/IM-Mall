import type { CurrentUser } from "@im-mall/api-client";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_KEEP_MS, DRAFTS_MAX, useDraftsStore } from "../src/stores/drafts";
import { useAuthStore } from "../src/stores/auth";

function signIn(id: string) {
  useAuthStore().user = { id, username: id, displayName: id } as CurrentUser;
}

/** 模拟刷新页面：新的 pinia，store 从 localStorage 重新读取。 */
function reload(userId: string) {
  setActivePinia(createPinia());
  signIn(userId);
  return useDraftsStore();
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());

describe("会话草稿", () => {
  it("刷新页面后恢复；只有空白时删除", () => {
    signIn("u1");
    const store = useDraftsStore();
    store.set("c1", "写了一半的话\n第二行");
    store.set("c2", "另一个会话");
    expect(reload("u1").get("c1")).toBe("写了一半的话\n第二行");

    const again = useDraftsStore();
    again.set("c1", "   ");
    expect(reload("u1").get("c1")).toBe("");
    expect(useDraftsStore().get("c2")).toBe("另一个会话");

    useDraftsStore().set("c2", "");
    expect(localStorage.getItem("imMall.drafts.u1")).toBeNull();
  });

  it("按用户分开存", () => {
    signIn("u1");
    useDraftsStore().set("c1", "u1 的草稿");
    expect(reload("u2").get("c1")).toBe("");
    expect(reload("u1").get("c1")).toBe("u1 的草稿");
  });

  it("超过 30 天的丢弃；超出数量时丢掉最久没改动的", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    signIn("u1");
    const store = useDraftsStore();
    store.set("old", "很久以前");
    vi.setSystemTime(DRAFT_KEEP_MS + 1000);
    store.set("new", "刚写的");
    expect(reload("u1").get("old")).toBe("");
    expect(useDraftsStore().get("new")).toBe("刚写的");

    const many = useDraftsStore();
    for (let i = 0; i < DRAFTS_MAX + 5; i++) {
      vi.setSystemTime(DRAFT_KEEP_MS + 2000 + i);
      many.set("c" + i, "草稿 " + i);
    }
    const reloaded = reload("u1");
    expect(reloaded.get("c0")).toBe("");
    expect(reloaded.get("c" + (DRAFTS_MAX + 4))).toBe("草稿 " + (DRAFTS_MAX + 4));
    expect(Object.keys(JSON.parse(localStorage.getItem("imMall.drafts.u1")!))).toHaveLength(DRAFTS_MAX);
  });

  it("存储内容损坏时当作没有草稿；退出登录时清掉", () => {
    localStorage.setItem("imMall.drafts.u1", "{不是 JSON");
    signIn("u1");
    const store = useDraftsStore();
    expect(store.get("c1")).toBe("");
    store.set("c1", "要清掉的");
    store.clearAll();
    expect(localStorage.getItem("imMall.drafts.u1")).toBeNull();
    expect(reload("u1").get("c1")).toBe("");
  });
});
