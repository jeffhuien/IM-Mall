// 确认卡片的操作（对应 apps/web/src/stores/messages.ts 的 applyAction、decideAction）与 conversations.openDirect。
import { ApiError, ErrorCode, type AiAction, type ConversationDetail, type Message } from "@im-mall/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
vi.mock("socket.io-client", () => ({ io: vi.fn() }));
vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  listMessages: vi.fn(),
  confirmAiAction: vi.fn(),
  cancelAiAction: vi.fn(),
  createDirect: vi.fn(),
}));

import * as api from "@im-mall/api-client";
import { resetAllStores } from "../src/platform";
import { selectChatConversation, useConversationsStore } from "../src/stores/conversations";
import { selectConversationMessages, useMessagesStore } from "../src/stores/messages";

const BOT = { id: "bot-1", username: "ai_assistant", displayName: "AI 助手", avatarUrl: null, isBot: true };
const action = (extra: Partial<AiAction> = {}): AiAction => ({
  id: "a1",
  tool: "create_group",
  status: "pending",
  expiresAt: "2099-01-01T00:00:00Z",
  items: [{ label: "群名", value: "周末聚餐" }],
  resultText: null,
  resultConversationId: null,
  ...extra,
});
const card = (extra: Partial<Message> = {}): Message =>
  ({
    id: "m1",
    conversationId: "c1",
    seq: 1,
    sender: BOT,
    clientMessageId: "aa:t1:1",
    type: "ai_action",
    content: "",
    file: null,
    createdAt: "2026-02-01T00:00:00Z",
    recall: null,
    mentions: [],
    action: action(),
    ...extra,
  }) as Message;
const current = () => selectConversationMessages("c1")(useMessagesStore.getState()).messages[0]!;

beforeEach(async () => {
  resetAllStores();
  vi.mocked(api.confirmAiAction).mockReset();
  vi.mocked(api.cancelAiAction).mockReset();
  vi.mocked(api.listMessages)
    .mockReset()
    .mockResolvedValueOnce({ rows: [card()], hasMore: false, nextCursor: null })
    .mockResolvedValue({ rows: [], hasMore: false, nextCursor: null });
  await useMessagesStore.getState().open("c1");
});

describe("applyAction", () => {
  it("已加载的卡片换成最新状态，其他字段不变", () => {
    useMessagesStore.getState().applyAction({ conversationId: "c1", messageId: "m1", action: action({ status: "confirmed" }) });
    expect(current().action?.status).toBe("confirmed");
    expect(current().seq).toBe(1);
  });

  it("没加载到的会话或消息不处理", () => {
    useMessagesStore.getState().applyAction({ conversationId: "other", messageId: "m1", action: action({ status: "confirmed" }) });
    useMessagesStore.getState().applyAction({ conversationId: "c1", messageId: "nope", action: action({ status: "confirmed" }) });
    expect(current().action?.status).toBe("pending");
    expect(useMessagesStore.getState().byConversation.other).toBeUndefined();
  });
});

describe("decideAction", () => {
  it("确认：调用 confirmAiAction（传卡片 ID），用返回的状态更新卡片", async () => {
    vi.mocked(api.confirmAiAction).mockResolvedValue(action({ status: "confirmed" }));
    await useMessagesStore.getState().decideAction(current(), "confirm");
    expect(api.confirmAiAction).toHaveBeenCalledWith("a1");
    expect(api.cancelAiAction).not.toHaveBeenCalled();
    expect(current().action?.status).toBe("confirmed");
  });

  it("取消：调用 cancelAiAction，状态变为已取消", async () => {
    vi.mocked(api.cancelAiAction).mockResolvedValue(action({ status: "cancelled" }));
    await useMessagesStore.getState().decideAction(current(), "cancel");
    expect(api.cancelAiAction).toHaveBeenCalledWith("a1");
    expect(api.confirmAiAction).not.toHaveBeenCalled();
    expect(current().action?.status).toBe("cancelled");
  });

  it("409（已过期、已处理）：用响应里的当前状态更新卡片，并抛出错误给界面显示", async () => {
    const error = new ApiError(409, ErrorCode.CONFLICT, "操作已过期", { action: action({ status: "expired" }) }, "req");
    vi.mocked(api.confirmAiAction).mockRejectedValue(error);
    await expect(useMessagesStore.getState().decideAction(current(), "confirm")).rejects.toBe(error);
    expect(current().action?.status).toBe("expired");
  });

  it("其他错误原样抛出，卡片不变", async () => {
    const error = new Error("offline");
    vi.mocked(api.cancelAiAction).mockRejectedValue(error);
    await expect(useMessagesStore.getState().decideAction(current(), "cancel")).rejects.toBe(error);
    expect(current().action?.status).toBe("pending");
  });

  it("消息没有 action 时什么也不做", async () => {
    await useMessagesStore.getState().decideAction(card({ action: null }), "confirm");
    expect(api.confirmAiAction).not.toHaveBeenCalled();
  });
});

const detail = (lastSeq: number) =>
  ({
    id: "d1",
    type: "direct",
    title: null,
    peer: BOT,
    memberCount: 2,
    lastSeq,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    canSend: true,
    unreadCount: 0,
    myRole: "member",
    mentionedMe: false,
    creatorId: "me",
    members: [],
  }) as ConversationDetail;

describe("openDirect", () => {
  it("创建（或取得）私聊并返回会话；还没有消息时不进会话列表", async () => {
    vi.mocked(api.createDirect).mockResolvedValue(detail(0));
    const result = await useConversationsStore.getState().openDirect("bot-1");
    expect(api.createDirect).toHaveBeenCalledWith("bot-1");
    expect(result.id).toBe("d1");
    expect(useConversationsStore.getState().conversations).toEqual([]);
  });

  it("还没有消息的私聊，聊天页也能取到会话（不显示“会话不存在”）", async () => {
    vi.mocked(api.createDirect).mockResolvedValue(detail(0));
    await useConversationsStore.getState().openDirect("bot-1");
    expect(selectChatConversation("d1")(useConversationsStore.getState())?.id).toBe("d1");
    expect(selectChatConversation("other")(useConversationsStore.getState())).toBeUndefined();
  });

  it("有消息后以列表里的会话为准", async () => {
    vi.mocked(api.createDirect).mockResolvedValue(detail(0));
    await useConversationsStore.getState().openDirect("bot-1");
    vi.mocked(api.createDirect).mockResolvedValue(detail(3));
    await useConversationsStore.getState().openDirect("bot-1");
    expect(selectChatConversation("d1")(useConversationsStore.getState())?.lastSeq).toBe(3);
  });

  it("已经有消息的私聊加入会话列表", async () => {
    vi.mocked(api.createDirect).mockResolvedValue(detail(3));
    await useConversationsStore.getState().openDirect("bot-1");
    expect(useConversationsStore.getState().conversations.map(c => c.id)).toEqual(["d1"]);
  });

  it("失败时抛错", async () => {
    vi.mocked(api.createDirect).mockRejectedValue(new Error("offline"));
    await expect(useConversationsStore.getState().openDirect("bot-1")).rejects.toThrow("offline");
  });
});
