import { ApiError, ErrorCode, type AiAction, type Message } from "@im-mall/api-client";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import AiActionCard from "../src/components/AiActionCard.vue";
import GroupInviteDialog from "../src/components/GroupInviteDialog.vue";
import { AI_ASSISTANT_ID, aiCardClientIdPrefix, aiReplyClientId } from "../src/composables/ai";
import { useAiStore } from "../src/stores/ai";
import { useMessagesStore } from "../src/stores/messages";

const { api } = vi.hoisted(() => ({ api: { listFriends: vi.fn(), addGroupMembers: vi.fn(), confirmAiAction: vi.fn(), cancelAiAction: vi.fn() } }));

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
    Array.from(document.querySelectorAll("button"))
      .find(b => b.textContent!.trim() === "邀请")!
      .click();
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

describe("智能体（docs/design/P3-07）", () => {
  it("进度行在一轮内累积，重新调用模型时只清空文字；确认卡片到达时移除气泡", () => {
    const store = useAiStore();
    store.started(ref);
    store.progress({ ...ref, text: "正在查看好友列表…" });
    store.started(ref);
    store.delta({ ...ref, text: "我来建群" });
    expect(store.streaming.get("c1")).toMatchObject({ text: "我来建群", progress: ["正在查看好友列表…"] });

    store.messageArrived({ ...reply(aiCardClientIdPrefix(ref.triggerMessageId) + "0123456789abcdef"), type: "ai_action" });
    expect(store.streaming.has("c1")).toBe(false);
  });
});

function action(overrides: Partial<AiAction> = {}): AiAction {
  return {
    id: "a1",
    tool: "create_group",
    status: "pending",
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    items: [
      { label: "群名", value: "周末爬山" },
      { label: "成员", value: "Bob、Carol" },
    ],
    resultText: null,
    resultConversationId: null,
    ...overrides,
  };
}

function card(a: AiAction): Message {
  return { ...reply("aa:x:y"), type: "ai_action", content: "请确认：建群「周末爬山」", action: a };
}

function buttons(label: string) {
  return Array.from(document.querySelectorAll("button")).filter(b => b.textContent!.trim() === label);
}

describe("确认卡片", () => {
  it("显示服务端生成的条目；确认后按返回的状态更新", async () => {
    const message = card(action());
    const store = useMessagesStore();
    store.byConversation["c1"] = { status: "ready", messages: [message], pending: [], hasMoreBefore: false, loadingBefore: false };
    api.confirmAiAction.mockResolvedValue(action({ status: "confirmed" }));
    const wrapper = mount(AiActionCard, { props: { message: store.byConversation["c1"]!.messages[0]! }, attachTo: document.body });

    expect(wrapper.text()).toContain("请确认：建群");
    expect(wrapper.text()).toContain("周末爬山");
    expect(wrapper.text()).toContain("Bob、Carol");
    expect(wrapper.find('[data-test="ai-action-status"]').text()).toContain("待确认");

    buttons("确认")[0]!.click();
    await flushPromises();
    expect(api.confirmAiAction).toHaveBeenCalledWith("a1");
    expect(store.byConversation["c1"]!.messages[0]!.action?.status).toBe("confirmed");
    await wrapper.setProps({ message: store.byConversation["c1"]!.messages[0]! });
    expect(buttons("确认")).toHaveLength(0);
  });

  it("409 时用返回的当前状态更新卡片", async () => {
    const message = card(action());
    const store = useMessagesStore();
    store.byConversation["c1"] = { status: "ready", messages: [message], pending: [], hasMoreBefore: false, loadingBefore: false };
    api.cancelAiAction.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "操作已处理", { action: action({ status: "succeeded", resultText: "已建群" }) }));
    mount(AiActionCard, { props: { message: store.byConversation["c1"]!.messages[0]! }, attachTo: document.body });

    buttons("取消")[0]!.click();
    await flushPromises();
    expect(store.byConversation["c1"]!.messages[0]!.action).toMatchObject({ status: "succeeded", resultText: "已建群" });
  });

  it("过了 expiresAt 显示为已过期，没有按钮", () => {
    const wrapper = mount(AiActionCard, { props: { message: card(action({ expiresAt: new Date(Date.now() - 1000).toISOString() })) }, attachTo: document.body });
    expect(wrapper.find('[data-test="ai-action-status"]').text()).toContain("已过期");
    expect(buttons("确认")).toHaveLength(0);
  });
});
