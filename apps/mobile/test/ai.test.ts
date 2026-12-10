// 对应 apps/web 的 AI 助手 store 与 composables/ai.ts：流式回复的状态、确认卡片的状态文字与倒计时。
import type { AiAction, Message } from "@im-mall/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
vi.mock("@im-mall/api-client", async importOriginal => ({ ...(await importOriginal<typeof import("@im-mall/api-client")>()), getFeatures: vi.fn() }));

import * as api from "@im-mall/api-client";
import { aiCardClientIdPrefix, aiReplyClientId, effectiveActionStatus, formatRemaining } from "../src/ai";
import { resetAllStores } from "../src/platform";
import { useAiStore } from "../src/stores/ai";

const store = () => useAiStore.getState();
const ref = { conversationId: "c1", triggerMessageId: "0194-aaaa" };
const botMessage = (clientMessageId: string, conversationId = "c1") => ({ conversationId, clientMessageId }) as Message;

beforeEach(() => {
  resetAllStores();
  vi.mocked(api.getFeatures).mockReset();
});

describe("功能开关", () => {
  it("启用时记下 AI 助手的用户 ID，未启用为 null", () => {
    store().applyFeatures({ notifications: true, aiAssistant: { userId: "bot-1" } });
    expect(store().assistantId).toBe("bot-1");
    store().applyFeatures({ notifications: true, aiAssistant: null });
    expect(store().assistantId).toBeNull();
  });

  it("refreshFeatures 读取接口；失败时保持原样", async () => {
    vi.mocked(api.getFeatures).mockResolvedValueOnce({ notifications: true, aiAssistant: { userId: "bot-1" } });
    await store().refreshFeatures();
    expect(store().assistantId).toBe("bot-1");
    vi.mocked(api.getFeatures).mockRejectedValueOnce(new Error("offline"));
    await store().refreshFeatures();
    expect(store().assistantId).toBe("bot-1");
  });

  it("退出登录后清空", () => {
    store().applyFeatures({ notifications: true, aiAssistant: { userId: "bot-1" } });
    store().delta({ ...ref, text: "你好" });
    resetAllStores();
    expect(store().assistantId).toBeNull();
    expect(store().streaming).toEqual({});
  });
});

describe("流式回复", () => {
  it("started 显示“正在回复”（文字为空），delta 用全文替换", () => {
    store().started(ref);
    expect(store().streaming.c1).toEqual({ triggerMessageId: "0194-aaaa", text: "", progress: [] });
    store().delta({ ...ref, text: "你" });
    store().delta({ ...ref, text: "你好" });
    expect(store().streaming.c1!.text).toBe("你好");
  });

  it("没收到 started 直接收到 delta 也显示", () => {
    store().delta({ ...ref, text: "你好" });
    expect(store().streaming.c1!.text).toBe("你好");
  });

  it("进度行按顺序累加；同一轮重新 started 时清空文字、保留进度", () => {
    store().progress({ ...ref, text: "正在查看好友列表…" });
    store().delta({ ...ref, text: "好的" });
    store().progress({ ...ref, text: "正在创建群聊…" });
    expect(store().streaming.c1).toMatchObject({ text: "好的", progress: ["正在查看好友列表…", "正在创建群聊…"] });
    store().started(ref);
    expect(store().streaming.c1).toMatchObject({ text: "", progress: ["正在查看好友列表…", "正在创建群聊…"] });
  });

  it("新一轮（触发消息不同）取代旧的，进度不沿用", () => {
    store().progress({ ...ref, text: "旧进度" });
    store().started({ conversationId: "c1", triggerMessageId: "0194-bbbb" });
    expect(store().streaming.c1).toEqual({ triggerMessageId: "0194-bbbb", text: "", progress: [] });
  });

  it("各会话互不影响", () => {
    store().delta({ ...ref, text: "一" });
    store().delta({ conversationId: "c2", triggerMessageId: "t2", text: "二" });
    expect(Object.keys(store().streaming).toSorted()).toEqual(["c1", "c2"]);
  });

  it("failed 移除半截回复；旧一轮的 failed 不影响新一轮", () => {
    store().delta({ ...ref, text: "半截" });
    store().failed({ conversationId: "c1", triggerMessageId: "other" });
    expect(store().streaming.c1).toBeDefined();
    store().failed(ref);
    expect(store().streaming.c1).toBeUndefined();
  });
});

describe("正式消息到达", () => {
  it("clientMessageId 为 ai:{触发消息 ID 去掉连字符} 时移除临时气泡，同一个会话的其他消息不移除", () => {
    store().delta({ ...ref, text: "你好" });
    store().messageArrived(botMessage("something-else"));
    store().messageArrived(botMessage(aiReplyClientId("0194-aaaa"), "c2"));
    expect(store().streaming.c1).toBeDefined();
    expect(aiReplyClientId("0194-aaaa")).toBe("ai:0194aaaa");
    store().messageArrived(botMessage("ai:0194aaaa"));
    expect(store().streaming.c1).toBeUndefined();
  });

  it("确认卡片（aa:{触发消息 ID}:…）到达时也移除", () => {
    store().progress({ ...ref, text: "正在整理…" });
    expect(aiCardClientIdPrefix("0194-aaaa")).toBe("aa:0194aaaa:");
    store().messageArrived(botMessage("aa:0194aaaa:1"));
    expect(store().streaming.c1).toBeUndefined();
  });

  it("clearStreaming 清空全部临时气泡", () => {
    store().delta({ ...ref, text: "你好" });
    store().clearStreaming();
    expect(store().streaming).toEqual({});
  });
});

describe("确认卡片的状态", () => {
  const action = (extra: Partial<AiAction> = {}): AiAction => ({
    id: "a1",
    tool: "create_group",
    status: "pending",
    expiresAt: "2026-02-01T00:05:00Z",
    items: [],
    resultText: null,
    resultConversationId: null,
    ...extra,
  });
  const at = (iso: string) => Date.parse(iso);

  it("待确认且已过期时显示为 expired；其他状态不变", () => {
    expect(effectiveActionStatus(action(), at("2026-02-01T00:04:59Z"))).toBe("pending");
    expect(effectiveActionStatus(action(), at("2026-02-01T00:05:00Z"))).toBe("expired");
    expect(effectiveActionStatus(action({ status: "succeeded" }), at("2026-02-01T01:00:00Z"))).toBe("succeeded");
  });

  it("剩余时间显示为 m:ss，过期后为 0:00", () => {
    expect(formatRemaining("2026-02-01T00:05:00Z", at("2026-02-01T00:00:00Z"))).toBe("5:00");
    expect(formatRemaining("2026-02-01T00:05:00Z", at("2026-02-01T00:04:55.500Z"))).toBe("0:05");
    expect(formatRemaining("2026-02-01T00:05:00Z", at("2026-02-01T00:06:00Z"))).toBe("0:00");
  });
});
