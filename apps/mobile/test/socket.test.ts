import type { ConversationSummary } from "@im-mall/api-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));

// 假的 socket.io 连接：记录监听的事件，测试里用 fire() 模拟服务端事件。
class FakeSocket {
  listeners = new Map<string, (...args: never[]) => void>();
  connect = vi.fn();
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
  getAccessToken: vi.fn(),
  refresh: vi.fn(),
}));

import * as api from "@im-mall/api-client";
import { realtimeEndpoint, resetAllStores } from "../src/platform";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { useSocketStore } from "../src/stores/socket";

let fake: FakeSocket;
const store = () => useSocketStore.getState();
const tokenRejected = { data: { code: api.ErrorCode.TOKEN_EXPIRED } };

beforeEach(() => {
  vi.useFakeTimers();
  fake = new FakeSocket();
  ioMock.mockReset().mockImplementation(() => fake);
  vi.mocked(api.listConversations).mockReset().mockResolvedValue([]);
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
