// 对应 apps/web/src/stores/drafts.ts：草稿按用户保存，退出会话后再进入时恢复，发送后清除，主动退出登录时清掉。
import { beforeEach, describe, expect, it, vi } from "vitest";

// AsyncStorage 和 expo-secure-store 是原生模块，测试里换成内存实现。
const disk = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => disk.get(key) ?? null,
    setItem: async (key: string, value: string) => void disk.set(key, value),
    removeItem: async (key: string) => void disk.delete(key),
  },
}));
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));

import { resetAllStores } from "../src/platform";
import { DRAFTS_MAX, DRAFT_KEEP_MS, useDraftsStore } from "../src/stores/drafts";

const store = () => useDraftsStore.getState();
const saved = (userId = "u1") => JSON.parse(disk.get(`imMall.drafts.${userId}`) ?? "{}") as Record<string, { text: string; at: number }>;

beforeEach(() => {
  disk.clear();
  resetAllStores();
});

describe("草稿", () => {
  it("输入一半退出，再进入（重新打开 App）时草稿还在", async () => {
    await store().load("u1");
    store().set("c1", "写了一半");
    expect(store().get("c1")).toBe("写了一半");
    expect(saved().c1!.text).toBe("写了一半");

    // 模拟重新打开 App：内存清空，只剩 AsyncStorage 里的内容。
    resetAllStores();
    expect(store().get("c1")).toBe("");
    await store().load("u1");
    expect(store().get("c1")).toBe("写了一半");
  });

  it("发送后清除：置为空白就删除，存储里也没有了", async () => {
    await store().load("u1");
    store().set("c1", "草稿");
    store().set("c1", "");
    expect(store().get("c1")).toBe("");
    expect(disk.has("imMall.drafts.u1")).toBe(false);

    store().set("c2", "   ");
    expect(store().get("c2")).toBe("");
  });

  it("按用户分开存：换账号看不到上一个账号的草稿", async () => {
    await store().load("u1");
    store().set("c1", "u1 的草稿");
    resetAllStores();
    await store().load("u2");
    expect(store().get("c1")).toBe("");
  });

  it("主动退出登录时清掉当前用户的草稿", async () => {
    await store().load("u1");
    store().set("c1", "草稿");
    await store().clearAll("u1");
    expect(store().get("c1")).toBe("");
    expect(disk.has("imMall.drafts.u1")).toBe(false);
  });

  it("超过 30 天的、内容损坏的、只有空白的不恢复", async () => {
    const now = Date.now();
    disk.set("imMall.drafts.u1", JSON.stringify({ old: { text: "旧", at: now - DRAFT_KEEP_MS - 1000 }, blank: { text: " ", at: now }, fresh: { text: "新", at: now }, bad: { text: 1 } }));
    await store().load("u1");
    expect([store().get("old"), store().get("blank"), store().get("bad"), store().get("fresh")]).toEqual(["", "", "", "新"]);

    resetAllStores();
    disk.set("imMall.drafts.u1", "不是 JSON");
    await store().load("u1");
    expect(store().get("fresh")).toBe("");
  });

  it("最多保留 100 个会话，丢掉最久没改动的", async () => {
    await store().load("u1");
    vi.useFakeTimers();
    for (let i = 0; i <= DRAFTS_MAX; i++) {
      vi.setSystemTime(1_000_000 + i);
      store().set(`c${i}`, `草稿${i}`);
    }
    vi.useRealTimers();
    expect(Object.keys(saved())).toHaveLength(DRAFTS_MAX);
    expect(store().get("c0")).toBe("");
    expect(store().get(`c${DRAFTS_MAX}`)).toBe(`草稿${DRAFTS_MAX}`);
  });

  it("读取期间退出登录：读到的草稿不写进内存", async () => {
    disk.set("imMall.drafts.u1", JSON.stringify({ c1: { text: "草稿", at: Date.now() } }));
    const loading = store().load("u1");
    resetAllStores();
    await loading;
    expect(store().get("c1")).toBe("");
  });
});
