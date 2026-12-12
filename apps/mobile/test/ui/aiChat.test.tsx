// AI 助手在聊天页里的显示（app/chat/[conversationId].tsx）：流式回复、进度、失败、群里 @ 后的回复、确认卡片。
// 接口（api-client）用假的，store 用真的；socket 事件由 socket.test.ts 验证过会调用下面这些 store 方法，这里直接调用它们模拟事件。
import { ApiError, ErrorCode, type AiAction, type ConversationSummary, type Message } from "@im-mall/api-client";
import * as api from "@im-mall/api-client";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import ChatScreen from "../../app/chat/[conversationId]";
import { resetAllStores } from "../../src/platform";
import { useAiStore } from "../../src/stores/ai";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useMessagesStore } from "../../src/stores/messages";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: jest.fn(), push: mockPush }),
  useLocalSearchParams: () => ({ conversationId: "c1" }),
}));
jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn(), launchCameraAsync: jest.fn(), requestCameraPermissionsAsync: jest.fn() }));
jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("@im-mall/api-client", () => ({
  ...jest.requireActual("@im-mall/api-client"),
  listMessages: jest.fn(),
  getConversation: jest.fn(),
  markRead: jest.fn(),
  confirmAiAction: jest.fn(),
  cancelAiAction: jest.fn(),
}));

const listMessages = jest.mocked(api.listMessages);
const confirmAiAction = jest.mocked(api.confirmAiAction);
const cancelAiAction = jest.mocked(api.cancelAiAction);

const ME = { id: "me", username: "me", displayName: "我", email: null, avatarUrl: null };
const BOT = { id: "bot-1", username: "ai_assistant", displayName: "AI 助手", avatarUrl: null, isBot: true };
const TRIGGER = "0194aaaa-0000-7000-8000-000000000001";
const ref = { conversationId: "c1", triggerMessageId: TRIGGER };
const FUTURE = new Date(Date.now() + 5 * 60_000).toISOString();

const message = (seq: number, extra: Partial<Message> = {}): Message =>
  ({
    id: `m${seq}`,
    conversationId: "c1",
    seq,
    sender: BOT,
    clientMessageId: `cm${seq}`,
    type: "text",
    content: `消息 ${seq}`,
    file: null,
    createdAt: new Date().toISOString(),
    recall: null,
    mentions: [],
    ...extra,
  }) as Message;
const action = (extra: Partial<AiAction> = {}): AiAction => ({
  id: "a1",
  tool: "create_group",
  status: "pending",
  expiresAt: FUTURE,
  items: [
    { label: "群名", value: "周末聚餐" },
    { label: "成员", value: "Bob、Carol" },
  ],
  resultText: null,
  resultConversationId: null,
  ...extra,
});
const cardMessage = (seq: number, extra: Partial<AiAction> = {}) => message(seq, { type: "ai_action", content: "", clientMessageId: `aa:${TRIGGER.replaceAll("-", "")}:1`, action: action(extra) });

const direct = (): ConversationSummary => ({
  id: "c1",
  type: "direct",
  title: null,
  peer: BOT,
  memberCount: 2,
  lastSeq: 1,
  lastMessage: null,
  lastMessageAt: null,
  createdAt: "2026-01-01T00:00:00.000000Z",
  canSend: true,
  unreadCount: 0,
  myRole: "member",
  mentionedMe: false,
});
const group = (): ConversationSummary => ({ ...direct(), type: "group", title: "项目组", peer: null, memberCount: 3 });

async function openChat(summary: ConversationSummary, rows: Message[]) {
  useConversationsStore.setState({ status: "ready", conversations: [summary] });
  listMessages.mockResolvedValueOnce({ rows, hasMore: false, nextCursor: null }).mockResolvedValue({ rows: [], hasMore: false, nextCursor: null });
  await render(<ChatScreen />);
  await waitFor(() => expect(useMessagesStore.getState().byConversation.c1?.status).toBe("ready"));
  await act(async () => {});
}
const ai = () => useAiStore.getState();

beforeEach(async () => {
  jest.clearAllMocks();
  resetAllStores();
  await AsyncStorage.clear();
  useAuthStore.setState({ status: "authenticated", user: ME as never });
  jest.mocked(api.markRead).mockResolvedValue(undefined as never);
  jest.mocked(api.getConversation).mockResolvedValue({ ...group(), members: [] } as never);
  listMessages.mockReset();
  confirmAiAction.mockReset();
  cancelAiAction.mockReset();
});

describe("流式回复", () => {
  it("开始生成：显示“AI 助手正在回复…”；文字到达后逐步替换为全文", async () => {
    await openChat(direct(), [message(1, { sender: { ...BOT, id: "me", isBot: false, displayName: "我" }, content: "你好" })]);
    expect(screen.queryByTestId("ai-streaming")).toBeNull();

    await act(async () => ai().started(ref));
    expect(screen.getByText("AI 助手正在回复…")).toBeTruthy();

    await act(async () => ai().delta({ ...ref, text: "你好，" }));
    expect(screen.getByText("你好，")).toBeTruthy();
    expect(screen.queryByText("AI 助手正在回复…")).toBeNull();

    await act(async () => ai().delta({ ...ref, text: "你好，有什么可以帮你？" }));
    expect(screen.getByText("你好，有什么可以帮你？")).toBeTruthy();
    expect(screen.queryByText("你好，")).toBeNull();
  });

  it("完成后被正式消息替换：只剩一条完整回复，不出现两条", async () => {
    await openChat(direct(), [message(1, { content: "之前的消息" })]);
    await act(async () => ai().delta({ ...ref, text: "完整回复" }));
    expect(screen.getAllByText("完整回复")).toHaveLength(1);

    const reply = message(2, { content: "完整回复", clientMessageId: "ai:" + TRIGGER.replaceAll("-", "") });
    await act(async () => {
      useMessagesStore.getState().receive(reply);
      ai().messageArrived(reply);
    });
    expect(screen.getAllByText("完整回复")).toHaveLength(1);
    expect(screen.queryByTestId("ai-streaming")).toBeNull();
  });

  it("生成失败（将要重试）：半截回复消失；最终失败时服务端发来的“暂时无法回答”显示为普通消息", async () => {
    await openChat(direct(), [message(1)]);
    await act(async () => ai().delta({ ...ref, text: "半截" }));
    expect(screen.getByText("半截")).toBeTruthy();

    await act(async () => ai().failed(ref));
    expect(screen.queryByText("半截")).toBeNull();
    expect(screen.queryByTestId("ai-streaming")).toBeNull();

    const failure = message(2, { content: "暂时无法回答，请稍后再试。", clientMessageId: "ai:" + TRIGGER.replaceAll("-", "") });
    await act(async () => useMessagesStore.getState().receive(failure));
    expect(screen.getByText("暂时无法回答，请稍后再试。")).toBeTruthy();
  });

  it("智能体执行工具时，在气泡上方按顺序显示进度文字", async () => {
    await openChat(direct(), [message(1)]);
    await act(async () => ai().progress({ ...ref, text: "正在查看好友列表…" }));
    expect(screen.getByText("AI 助手正在回复…")).toBeTruthy();
    await act(async () => ai().progress({ ...ref, text: "正在整理群成员…" }));
    expect(screen.getAllByTestId("ai-progress").map(node => node.children.join(""))).toEqual(["正在查看好友列表…", "正在整理群成员…"]);
  });

  it("别的会话的流式回复不显示在当前会话里", async () => {
    await openChat(direct(), [message(1)]);
    await act(async () => ai().delta({ conversationId: "other", triggerMessageId: "t9", text: "别处的回复" }));
    expect(screen.queryByText("别处的回复")).toBeNull();
  });

  it("私聊里流式气泡不重复显示发送者名字（名字只在顶部）", async () => {
    await openChat(direct(), [message(1)]);
    await act(async () => ai().delta({ ...ref, text: "私聊回复" }));
    expect(screen.queryByText("AI 助手 机器人")).toBeNull();
  });

  it("群聊：@AI 助手后回复流式显示，带发送者名字和机器人标记，完成后换成正式消息", async () => {
    await openChat(group(), [message(1, { sender: { ...BOT, id: "u-bob", displayName: "Bob", isBot: false }, content: "@AI 助手 今天天气？", mentions: ["bot-1"] })]);
    await act(async () => ai().started(ref));
    expect(screen.getByText("AI 助手正在回复…")).toBeTruthy();
    await act(async () => ai().delta({ ...ref, text: "@Bob 今天晴" }));
    expect(screen.getByText("@Bob 今天晴")).toBeTruthy();
    expect(screen.getByText("AI 助手 机器人")).toBeTruthy();

    const reply = message(2, { content: "@Bob 今天晴", mentions: ["u-bob"], clientMessageId: "ai:" + TRIGGER.replaceAll("-", "") });
    await act(async () => {
      useMessagesStore.getState().receive(reply);
      ai().messageArrived(reply);
    });
    expect(screen.queryByTestId("ai-streaming")).toBeNull();
    expect(screen.getAllByText("@Bob 今天晴")).toHaveLength(1);
    // 正式消息上的名字与机器人标记
    expect(screen.getByText("AI 助手")).toBeTruthy();
    expect(screen.getByText("机器人")).toBeTruthy();
  });
});

describe("确认卡片", () => {
  it("ai_action 消息显示为卡片：标题、摘要、待确认状态与倒计时、确认与取消按钮", async () => {
    await openChat(direct(), [cardMessage(1)]);
    expect(screen.getByTestId("ai-action-card")).toBeTruthy();
    expect(screen.getByText("请确认：建群")).toBeTruthy();
    expect(screen.getByText("群名")).toBeTruthy();
    expect(screen.getByText("周末聚餐")).toBeTruthy();
    expect(screen.getByText("成员")).toBeTruthy();
    expect(screen.getByText("Bob、Carol")).toBeTruthy();
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent(/^待确认 · [45]:\d\d$/);
    expect(screen.getByRole("button", { name: "确认操作" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消操作" })).toBeTruthy();
  });

  it("三种工具的标题", async () => {
    await openChat(direct(), [cardMessage(1, { tool: "invite_to_group" }), cardMessage(2, { tool: "send_friend_request" })]);
    expect(screen.getByText("请确认：邀请进群")).toBeTruthy();
    expect(screen.getByText("请确认：加好友")).toBeTruthy();
  });

  it("点“确认”：调用 confirmAiAction，状态变为已确认，按钮消失（再次点击不会重复提交）", async () => {
    await openChat(direct(), [cardMessage(1)]);
    let finish!: (value: AiAction) => void;
    confirmAiAction.mockReturnValue(new Promise(resolve => (finish = resolve)));

    await fireEvent.press(screen.getByRole("button", { name: "确认操作" }));
    expect(confirmAiAction).toHaveBeenCalledWith("a1");
    expect(screen.getByText("确认中…")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "确认操作" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消操作" }));
    expect(confirmAiAction).toHaveBeenCalledTimes(1);
    expect(cancelAiAction).not.toHaveBeenCalled();

    await act(async () => finish(action({ status: "confirmed" })));
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("已确认，正在执行…");
    expect(screen.queryByRole("button", { name: "确认操作" })).toBeNull();
    expect(screen.queryByRole("button", { name: "取消操作" })).toBeNull();
  });

  it("点“取消”：调用 cancelAiAction，状态变为已取消", async () => {
    await openChat(direct(), [cardMessage(1)]);
    cancelAiAction.mockResolvedValue(action({ status: "cancelled" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消操作" }));
    expect(cancelAiAction).toHaveBeenCalledWith("a1");
    expect(confirmAiAction).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("ai-action-status")).toHaveTextContent("已取消"));
    expect(screen.queryByRole("button", { name: "确认操作" })).toBeNull();
  });

  it("状态实时更新（ai.action.updated）：确认后执行成功，显示结果，并可打开新建的群聊", async () => {
    await openChat(direct(), [cardMessage(1)]);
    await act(async () => useMessagesStore.getState().applyAction({ conversationId: "c1", messageId: "m1", action: action({ status: "executing" }) }));
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("正在执行…");

    await act(async () =>
      useMessagesStore.getState().applyAction({ conversationId: "c1", messageId: "m1", action: action({ status: "succeeded", resultText: "已创建群聊“周末聚餐”", resultConversationId: "g9" }) }),
    );
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("已完成");
    expect(screen.getByText("已创建群聊“周末聚餐”")).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "打开群聊" }));
    expect(mockPush).toHaveBeenCalledWith("/chat/g9");
  });

  it("执行失败：显示“没有完成”和原因", async () => {
    await openChat(direct(), [cardMessage(1, { status: "failed", resultText: "对方已关闭好友申请" })]);
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("没有完成");
    expect(screen.getByText("对方已关闭好友申请")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "确认操作" })).toBeNull();
  });

  it("已过期（服务端返回 expired，或 pending 已超过 expiresAt）：显示已过期，没有按钮", async () => {
    await openChat(direct(), [cardMessage(1, { status: "expired" }), cardMessage(2, { status: "pending", expiresAt: new Date(Date.now() - 1000).toISOString() })]);
    expect(screen.getAllByText("已过期，没有执行")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "确认操作" })).toBeNull();
  });

  it("409（已过期、已被处理）：卡片按服务端返回的当前状态更新，并显示原因", async () => {
    await openChat(direct(), [cardMessage(1)]);
    confirmAiAction.mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "操作已过期，没有执行", { action: action({ status: "expired" }) }, "req"));
    await fireEvent.press(screen.getByRole("button", { name: "确认操作" }));
    expect(await screen.findByText("操作已过期，没有执行")).toBeTruthy();
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("已过期，没有执行");
    expect(screen.queryByRole("button", { name: "确认操作" })).toBeNull();
  });

  it("网络错误：显示提示，卡片仍待确认，可以再点", async () => {
    await openChat(direct(), [cardMessage(1)]);
    cancelAiAction.mockRejectedValueOnce(new Error("offline"));
    await fireEvent.press(screen.getByRole("button", { name: "取消操作" }));
    expect(await screen.findByText("无法连接服务器，请稍后重试")).toBeTruthy();
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent(/^待确认/);

    cancelAiAction.mockResolvedValueOnce(action({ status: "cancelled" }));
    await fireEvent.press(screen.getByRole("button", { name: "取消操作" }));
    await waitFor(() => expect(screen.getByTestId("ai-action-status")).toHaveTextContent("已取消"));
    expect(screen.queryByText("无法连接服务器，请稍后重试")).toBeNull();
  });

  it("卡片消息到达时，这一轮的临时气泡和进度被移除", async () => {
    await openChat(direct(), [message(1)]);
    await act(async () => ai().progress({ ...ref, text: "正在整理群成员…" }));
    expect(screen.getByText("正在整理群成员…")).toBeTruthy();

    const card = cardMessage(2);
    await act(async () => {
      useMessagesStore.getState().receive(card);
      ai().messageArrived(card);
    });
    expect(screen.getByTestId("ai-action-card")).toBeTruthy();
    expect(screen.queryByText("正在整理群成员…")).toBeNull();
    expect(screen.queryByTestId("ai-streaming")).toBeNull();
  });
});

describe("倒计时", () => {
  afterEach(() => jest.useRealTimers());

  it("每秒刷新剩余时间，到期后变为已过期并隐藏按钮", async () => {
    jest.useFakeTimers({ now: new Date("2026-02-01T00:00:00Z") });
    await openChat(direct(), [cardMessage(1, { expiresAt: "2026-02-01T00:00:03Z" })]);
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("待确认 · 0:03");

    await act(async () => jest.advanceTimersByTime(1000));
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("待确认 · 0:02");

    await act(async () => jest.advanceTimersByTime(2000));
    expect(screen.getByTestId("ai-action-status")).toHaveTextContent("已过期，没有执行");
    expect(screen.queryByRole("button", { name: "确认操作" })).toBeNull();
  });
});
