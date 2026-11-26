import type { Message } from "@im-mall/api-client";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import GroupInviteDialog from "../src/components/GroupInviteDialog.vue";
import { AI_ASSISTANT_ID, aiReplyClientId } from "../src/composables/ai";
import { useAiStore } from "../src/stores/ai";

const { api } = vi.hoisted(() => ({ api: { listFriends: vi.fn(), addGroupMembers: vi.fn() } }));

vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  ...api,
}));

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

const ref = { conversationId: "c1", triggerMessageId: "0193a6b0-0000-7000-8000-000000000001" };

function reply(clientMessageId: string): Message {
  const ai = { id: AI_ASSISTANT_ID, username: "ai_assistant", displayName: "AI 助手", avatarUrl: null, isBot: true };
  return { id: "m9", conversationId: "c1", seq: 9, sender: ai, clientMessageId, type: "text", content: "答", file: null, createdAt: new Date().toISOString(), recall: null, mentions: [] };
}

describe("AI store", () => {
  it("功能开关、流式文字、重试时清空、正式消息到达后移除", () => {
    const store = useAiStore();
    store.applyFeatures({ notifications: true, aiAssistant: { userId: AI_ASSISTANT_ID } });
    expect(store.assistantId).toBe(AI_ASSISTANT_ID);

    store.started(ref);
    store.delta({ ...ref, text: "半截" });
    expect(store.streaming.get("c1")?.text).toBe("半截");
    store.failed(ref);
    expect(store.streaming.has("c1")).toBe(false);

    store.started(ref);
    store.delta({ ...ref, text: "完整" });
    store.messageArrived(reply("ai:other"));
    expect(store.streaming.has("c1")).toBe(true);
    store.messageArrived(reply(aiReplyClientId(ref.triggerMessageId)));
    expect(store.streaming.has("c1")).toBe(false);

    store.applyFeatures({ notifications: true, aiAssistant: null });
    expect(store.assistantId).toBeNull();
  });
});

describe("邀请 AI 助手进群", () => {
  it("启用且不在群里时作为第一个候选，可以和好友一起邀请", async () => {
    useAiStore().assistantId = AI_ASSISTANT_ID;
    api.listFriends.mockResolvedValue({ rows: [] });
    api.addGroupMembers.mockResolvedValue({ added: [{ id: AI_ASSISTANT_ID }] });
    mount(GroupInviteDialog, { props: { conversationId: "c1", memberIds: ["u1"] }, attachTo: document.body });
    await flushPromises();

    const option = document.querySelector('[data-test="invite-ai"]');
    expect(option?.textContent).toContain("AI 助手");
    option!.querySelector<HTMLInputElement>("input")!.click();
    await flushPromises();
    Array.from(document.querySelectorAll("button")).find(b => b.textContent!.trim() === "邀请")!.click();
    await flushPromises();
    expect(api.addGroupMembers).toHaveBeenCalledWith("c1", [AI_ASSISTANT_ID]);
  });

  it("已在群里时不显示", async () => {
    useAiStore().assistantId = AI_ASSISTANT_ID;
    api.listFriends.mockResolvedValue({ rows: [] });
    mount(GroupInviteDialog, { props: { conversationId: "c1", memberIds: [AI_ASSISTANT_ID] }, attachTo: document.body });
    await flushPromises();
    expect(document.querySelector('[data-test="invite-ai"]')).toBeNull();
  });
});
