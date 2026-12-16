import type { ConversationSummary } from "@im-mall/api-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));

// 假的 socket.io 连接：记录监听的事件，测试里用 fire() 模拟服务端事件。
class FakeSocket {
  listeners = new Map<string, (...args: never[]) => void>();
  sendBuffer: unknown[] = [];
  connect = vi.fn();
  connected = true;
  emitWithAck = vi.fn();
  timeout = vi.fn(() => this);
  disconnect = vi.fn();
  on(event: string, handler: (...args: never[]) => void) {
    this.listeners.set(event, handler);
    return this;
  }
  removeAllListeners() {
    this.listeners.clear();
    return this;
  }
  fire(event: string, ...args: unknown[]) {
    this.listeners.get(event)?.(...(args as never[]));
  }
}
const ioMock = vi.hoisted(() => vi.fn());
vi.mock("socket.io-client", () => ({ io: ioMock }));

vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  getFeatures: vi.fn(),
  getUnreadNotificationCount: vi.fn(),
  listFriends: vi.fn(),
  pendingRequestCount: vi.fn(),
  getAccessToken: vi.fn(),
  refresh: vi.fn(),
}));

import * as api from "@im-mall/api-client";
import { realtimeEndpoint, resetAllStores } from "../src/platform";
import { useAiStore } from "../src/stores/ai";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { useFriendsStore } from "../src/stores/friends";
import { useMessagesStore } from "../src/stores/messages";
import { useNotificationsStore } from "../src/stores/notifications";
import { useSocketStore } from "../src/stores/socket";

let fake: FakeSocket;
const store = () => useSocketStore.getState();
const tokenRejected = { data: { code: api.ErrorCode.TOKEN_EXPIRED } };

beforeEach(() => {
  vi.useFakeTimers();
  fake = new FakeSocket();
  ioMock.mockReset().mockImplementation(() => fake);
  vi.mocked(api.listConversations).mockReset().mockResolvedValue([]);
  vi.mocked(api.listFriends).mockReset().mockResolvedValue([]);
  vi.mocked(api.pendingRequestCount).mockReset().mockResolvedValue(0);
  vi.mocked(api.getFeatures)
    .mockReset()
    .mockResolvedValue({ notifications: false, aiAssistant: null } as never);
  vi.mocked(api.getUnreadNotificationCount).mockReset().mockResolvedValue({ count: 0 });
  vi.mocked(api.refresh)
    .mockReset()
    .mockResolvedValue(undefined as never);
  useAuthStore.setState({ status: "authenticated", user: { id: "me" } as never });
  resetAllStores();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("连接", () => {
  it("只用 websocket，握手时读取最新的 access token", async () => {
    store().connect();
    const [url, options] = ioMock.mock.calls[0]!;
    expect(url).toBe(realtimeEndpoint.url);
    expect(options).toMatchObject({ path: realtimeEndpoint.path, transports: ["websocket"] });
    expect(fake.connect).toHaveBeenCalled();

    vi.mocked(api.getAccessToken).mockResolvedValue("tok");
    const cb = vi.fn();
    options.auth(cb);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledWith({ token: "tok" }));
  });

  it("重复调用 connect 只建一个连接", () => {
    store().connect();
    store().connect();
    expect(ioMock).toHaveBeenCalledTimes(1);
  });

  it("每次连上后刷新会话列表", async () => {
    store().connect();
    fake.fire("connect");
    expect(store().status).toBe("connected");
    expect(api.listConversations).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(useConversationsStore.getState().status).toBe("ready"));
    fake.fire("disconnect", "transport close");
    fake.fire("connect");
    expect(api.listConversations).toHaveBeenCalledTimes(2);
  });
});

describe("好友", () => {
  const friend = { id: "u1", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false, friendSince: "2026-01-01T00:00:00Z", online: false };

  it("每次连上后刷新好友列表和待处理数", async () => {
    vi.mocked(api.pendingRequestCount).mockResolvedValue(3);
    store().connect();
    fake.fire("connect");
    await vi.waitFor(() => expect(useFriendsStore.getState().status).toBe("ready"));
    expect(useFriendsStore.getState().pendingReceived).toBe(3);
    fake.fire("disconnect", "transport close");
    fake.fire("connect");
    expect(api.listFriends).toHaveBeenCalledTimes(2);
  });

  it("presence.changed、friend.request.created、friend.request.accepted 交给 friends store", async () => {
    useFriendsStore.setState({ status: "ready", friends: [friend] });
    store().connect();
    fake.fire("presence.changed", { userId: "u1", online: true });
    expect(useFriendsStore.getState().friends[0]?.online).toBe(true);
    fake.fire("friend.request.created", {});
    expect(useFriendsStore.getState().pendingReceived).toBe(1);
    fake.fire("friend.request.accepted", { request: {}, friend: { ...friend, id: "u2", displayName: "Bob" } });
    expect(useFriendsStore.getState().friends.map(item => item.id)).toEqual(["u1", "u2"]);
  });
});

describe("断线提示", () => {
  it("断开超过 2 秒才为 true，连上后恢复", () => {
    store().connect();
    fake.fire("connect");
    fake.fire("disconnect", "transport close");
    expect(store().status).toBe("reconnecting");

    vi.advanceTimersByTime(1900);
    expect(store().disconnected).toBe(false);
    vi.advanceTimersByTime(200);
    expect(store().disconnected).toBe(true);

    fake.fire("connect");
    expect(store().disconnected).toBe(false);
  });

  it("2 秒内重连成功不提示", () => {
    store().connect();
    fake.fire("connect");
    fake.fire("disconnect", "transport close");
    vi.advanceTimersByTime(1000);
    fake.fire("connect");
    vi.advanceTimersByTime(5000);
    expect(store().disconnected).toBe(false);
  });
});

describe("令牌被拒绝", () => {
  it("刷新令牌后重连", async () => {
    store().connect();
    fake.connect.mockClear();
    fake.fire("connect_error", tokenRejected);
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it("服务端因令牌过期断开（io server disconnect）时同样刷新后重连", async () => {
    store().connect();
    fake.fire("connect");
    fake.connect.mockClear();
    fake.fire("disconnect", "io server disconnect");
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
  });

  it("连续被拒绝最多重试 2 次，之后停止并断开", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    store().connect();
    fake.connect.mockClear();
    for (let i = 0; i < 2; i++) {
      fake.fire("connect_error", tokenRejected);
      await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(i + 1));
    }
    fake.fire("connect_error", tokenRejected);
    expect(fake.connect).toHaveBeenCalledTimes(2);
    expect(fake.disconnect).toHaveBeenCalled();
    expect(store().status).toBe("idle");
  });

  it("登录已失效（刷新被拒绝）时不再重连", async () => {
    vi.mocked(api.refresh).mockRejectedValue(new api.AuthExpiredError());
    store().connect();
    fake.connect.mockClear();
    fake.fire("connect_error", tokenRejected);
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalled());
    await Promise.resolve();
    expect(fake.connect).not.toHaveBeenCalled();
  });

  it("其他连接错误由 socket.io 自动重连，状态为 reconnecting", () => {
    store().connect();
    fake.fire("connect_error", new Error("xhr poll error"));
    expect(store().status).toBe("reconnecting");
    expect(api.refresh).not.toHaveBeenCalled();
  });
});

describe("前后台切换", () => {
  it("切到后台断开；回到前台且已登录时重连", () => {
    store().connect();
    store().appStateChanged("background");
    expect(fake.disconnect).toHaveBeenCalled();
    expect(store().status).toBe("idle");

    const second = new FakeSocket();
    ioMock.mockImplementation(() => second);
    store().appStateChanged("active");
    expect(ioMock).toHaveBeenCalledTimes(2);
    expect(second.connect).toHaveBeenCalled();
  });

  it("未登录时回到前台不连接", () => {
    useAuthStore.setState({ status: "anonymous", user: null });
    store().appStateChanged("active");
    expect(ioMock).not.toHaveBeenCalled();
  });
});

const summary = (id: string): ConversationSummary =>
  ({
    id,
    type: "group",
    title: id,
    peer: null,
    memberCount: 3,
    lastSeq: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    canSend: true,
    unreadCount: 0,
    myRole: "member",
    mentionedMe: false,
  }) as ConversationSummary;

describe("事件分发", () => {
  it("会话事件交给 conversations store", async () => {
    store().connect();
    fake.fire("conversation.created", summary("g1"));
    expect(useConversationsStore.getState().conversations.map(item => item.id)).toEqual(["g1"]);

    fake.fire("message.created", { conversationId: "g1", seq: 1, sender: { id: "other", displayName: "Bob" }, type: "text", content: "hi", mentions: [], createdAt: "2026-02-01T00:00:00Z" });
    expect(useConversationsStore.getState().conversations[0]).toMatchObject({ unreadCount: 1, lastSeq: 1 });

    fake.fire("conversation.read", { conversationId: "g1", lastReadSeq: 1, unreadCount: 0 });
    expect(useConversationsStore.getState().conversations[0]!.unreadCount).toBe(0);

    const reload = vi.spyOn(useConversationsStore.getState(), "updated").mockImplementation(() => {});
    fake.fire("conversation.updated", { conversationId: "g1" });
    expect(reload).toHaveBeenCalledWith("g1");
    reload.mockRestore();

    fake.fire("conversation.removed", { conversationId: "g1" });
    expect(useConversationsStore.getState().kickedIds).toEqual(["g1"]);
  });
});

describe("退出登录", () => {
  it("重置时断开连接", () => {
    store().connect();
    resetAllStores();
    expect(fake.disconnect).toHaveBeenCalled();
    expect(store().status).toBe("idle");
    expect(store().disconnected).toBe(false);
  });
});

describe("发送消息", () => {
  const body = { conversationId: "c1", clientMessageId: "cm1", content: "你好" };

  it("发出 message.send 并返回服务端确认的消息", async () => {
    store().connect();
    const saved = { id: "m1", seq: 1 };
    fake.emitWithAck.mockResolvedValue({ code: 0, data: saved, msg: "ok", requestId: "r" });
    await expect(store().sendMessage(body)).resolves.toBe(saved);
    expect(fake.timeout).toHaveBeenCalledWith(10_000);
    expect(fake.emitWithAck).toHaveBeenCalledWith("message.send", body);
  });

  it("服务端拒绝：抛 ApiError，带错误码和提示", async () => {
    store().connect();
    fake.emitWithAck.mockResolvedValue({ code: api.ErrorCode.FORBIDDEN, data: null, msg: "你们已不是好友，不能发送消息", requestId: "r" });
    await expect(store().sendMessage(body)).rejects.toMatchObject({ code: api.ErrorCode.FORBIDDEN, message: "你们已不是好友，不能发送消息" });
  });

  it("未连接或等待确认超时：抛 NetworkError，可以用同一个 clientMessageId 重试", async () => {
    const unconnected = expect(store().sendMessage(body)).rejects.toBeInstanceOf(api.NetworkError);
    await vi.advanceTimersByTimeAsync(5000);
    await unconnected;
    store().connect();
    fake.connected = false;
    const disconnected = expect(store().sendMessage(body)).rejects.toBeInstanceOf(api.NetworkError);
    await vi.advanceTimersByTimeAsync(5000);
    await disconnected;
    fake.connected = true;
    fake.emitWithAck.mockRejectedValue(new Error("operation has timed out"));
    await expect(store().sendMessage(body)).rejects.toBeInstanceOf(api.NetworkError);
  });

  it("从后台回来、连接还没建好时发送：等连上后再发，不直接失败（系统文件选择器会让 App 进入后台）", async () => {
    store().connect();
    store().appStateChanged("background");
    const second = new FakeSocket();
    ioMock.mockImplementation(() => second);
    const saved = { id: "m1", seq: 1 };
    second.emitWithAck.mockResolvedValue({ code: 0, data: saved, msg: "ok", requestId: "r" });
    // 选完文件的结果先到，App 回到前台的事件还没来，此时没有连接。
    const sending = store().sendMessage(body);
    store().appStateChanged("active");
    second.connected = true;
    second.fire("connect");
    await expect(sending).resolves.toBe(saved);
  });

  it("断线时丢掉缓冲的发送，重连后不会补发（失败的消息由用户点重试）", () => {
    store().connect();
    fake.sendBuffer.push("待发");
    fake.fire("disconnect", "transport close");
    expect(fake.sendBuffer).toEqual([]);
  });
});

describe("message.recalled 事件", () => {
  it("同时交给 messages store 和 conversations store", () => {
    const applyMessages = vi.spyOn(useMessagesStore.getState(), "applyRecall");
    const applyConversations = vi.spyOn(useConversationsStore.getState(), "applyRecall");
    store().connect();
    const message = { id: "m1", conversationId: "g1", seq: 1, recall: { by: { id: "other", displayName: "Bob" }, at: "2026-02-01T00:00:00Z" } };
    fake.fire("message.recalled", message);
    expect(applyMessages).toHaveBeenCalledWith(message);
    expect(applyConversations).toHaveBeenCalledWith(message);
  });
});

describe("AI 助手事件", () => {
  const ref = { conversationId: "c1", triggerMessageId: "t-1" };

  it("流式回复、进度交给 ai store；机器人的正式回复到达后移除临时气泡", () => {
    store().connect();
    fake.fire("ai.reply.started", ref);
    fake.fire("ai.agent.progress", { ...ref, text: "正在查看好友列表…" });
    fake.fire("ai.reply.delta", { ...ref, text: "你好" });
    expect(useAiStore.getState().streaming.c1).toEqual({ triggerMessageId: "t-1", text: "你好", progress: ["正在查看好友列表…"] });

    fake.fire("message.created", {
      conversationId: "c1",
      seq: 1,
      sender: { id: "bot", displayName: "AI 助手", isBot: true },
      clientMessageId: "ai:t1",
      type: "text",
      content: "你好",
      mentions: [],
      createdAt: "2026-02-01T00:00:00Z",
    });
    expect(useAiStore.getState().streaming.c1).toBeUndefined();
  });

  it("生成失败（将要重试）时移除半截回复", () => {
    store().connect();
    fake.fire("ai.reply.delta", { ...ref, text: "半截" });
    fake.fire("ai.reply.failed", ref);
    expect(useAiStore.getState().streaming.c1).toBeUndefined();
  });

  it("人发的消息不会移除临时气泡", () => {
    store().connect();
    fake.fire("ai.reply.delta", { ...ref, text: "你好" });
    fake.fire("message.created", {
      conversationId: "c1",
      seq: 1,
      sender: { id: "other", displayName: "Bob", isBot: false },
      clientMessageId: "ai:t1",
      type: "text",
      content: "x",
      mentions: [],
      createdAt: "2026-02-01T00:00:00Z",
    });
    expect(useAiStore.getState().streaming.c1).toBeDefined();
  });

  it("ai.action.updated 交给 messages store 更新卡片", () => {
    const applyAction = vi.spyOn(useMessagesStore.getState(), "applyAction");
    store().connect();
    const data = { conversationId: "c1", messageId: "m1", action: { id: "a1", status: "confirmed" } };
    fake.fire("ai.action.updated", data);
    expect(applyAction).toHaveBeenCalledWith(data);
  });

  it("每次连上：读取功能开关，并丢掉断线期间留下的临时气泡", async () => {
    vi.mocked(api.getFeatures).mockResolvedValue({ notifications: true, aiAssistant: { userId: "bot-1" } } as never);
    store().connect();
    fake.fire("ai.reply.delta", { ...ref, text: "半截" });
    fake.fire("connect");
    expect(useAiStore.getState().streaming).toEqual({});
    await vi.waitFor(() => expect(useAiStore.getState().assistantId).toBe("bot-1"));
  });
});

describe("通知", () => {
  const notification = { id: "n1", type: "mention", readAt: null } as never;

  it("每次连上后读取功能开关和未读数（含重连、回到前台）", async () => {
    vi.mocked(api.getFeatures).mockResolvedValue({ notifications: true, aiAssistant: null });
    vi.mocked(api.getUnreadNotificationCount).mockResolvedValue({ count: 4 });
    store().connect();
    fake.fire("connect");
    await vi.waitFor(() => expect(useNotificationsStore.getState().unreadCount).toBe(4));
    expect(useNotificationsStore.getState().enabled).toBe(true);

    vi.mocked(api.getUnreadNotificationCount).mockResolvedValue({ count: 6 });
    store().appStateChanged("background");
    store().appStateChanged("active");
    fake.fire("connect");
    await vi.waitFor(() => expect(useNotificationsStore.getState().unreadCount).toBe(6));
  });

  it("notification.created 更新未读数并插到列表顶部；notification.read 同步已读和未读数", () => {
    useNotificationsStore.setState({ enabled: true, loaded: true, unreadCount: 0, items: [] });
    store().connect();
    fake.fire("notification.created", { notification, unreadCount: 1 });
    expect(useNotificationsStore.getState().unreadCount).toBe(1);
    expect(useNotificationsStore.getState().items.map(n => n.id)).toEqual(["n1"]);

    fake.fire("notification.read", { ids: ["n1"], unreadCount: 0 });
    expect(useNotificationsStore.getState().unreadCount).toBe(0);
    expect(useNotificationsStore.getState().items[0]?.readAt).not.toBeNull();
  });
});
