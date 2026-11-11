import { ErrorCode } from "@im-mall/api-client";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type AuthSession, AuthExpiredError, createRealtimeConnection, NetworkError, wireRealtime } from "../src";

type Handler = (...args: never[]) => void;

/** 最小的假 socket.io 客户端：记录监听、手动触发事件。 */
class FakeSocket {
  connected = false;
  sendBuffer: unknown[] = [];
  handlers = new Map<string, Handler[]>();
  connectCalls = 0;
  disconnectCalls = 0;
  emitted: unknown[][] = [];
  ackResult: unknown = undefined;
  ackError: Error | null = null;

  on(event: string, handler: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    return this;
  }
  removeAllListeners() {
    this.handlers.clear();
    return this;
  }
  connect() {
    this.connectCalls++;
    return this;
  }
  disconnect() {
    this.disconnectCalls++;
    this.connected = false;
    return this;
  }
  timeout() {
    return {
      emitWithAck: async (...args: unknown[]) => {
        this.emitted.push(args);
        if (this.ackError) throw this.ackError;
        return this.ackResult;
      },
    };
  }
  /** 模拟服务端或网络触发事件。 */
  fire(event: string, ...args: unknown[]) {
    for (const handler of this.handlers.get(event) ?? []) (handler as (...a: unknown[]) => void)(...args);
  }
  open() {
    this.connected = true;
    this.fire("connect");
  }
}

function setup(authOverrides: Partial<AuthSession> = {}) {
  const socket = new FakeSocket();
  const options: { value: Record<string, unknown> | null } = { value: null };
  const io = vi.fn((_url: string, opts: Record<string, unknown>) => {
    options.value = opts;
    return socket;
  });
  const auth = {
    getAccessToken: vi.fn(async () => "token-1"),
    refresh: vi.fn(async () => "token-2"),
    ...authOverrides,
  } as unknown as AuthSession;
  const realtime = createRealtimeConnection({ url: "http://api.test", path: "/api/socket.io", auth, io: io as never });
  return { socket, options, io, auth, realtime };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("createRealtimeConnection", () => {
  it("只用 websocket，auth 用函数形式每次取最新令牌", async () => {
    const { realtime, options, auth } = setup();

    realtime.start();

    expect(options.value).toMatchObject({ path: "/api/socket.io", transports: ["websocket"], autoConnect: false, reconnection: true });
    const cb = vi.fn();
    (options.value!.auth as (cb: (data: unknown) => void) => void)(cb);
    await flush();
    expect(cb).toHaveBeenCalledWith({ token: "token-1" });
    expect(auth.getAccessToken).toHaveBeenCalledTimes(1);
  });

  it("start 重复调用无效；连接成功后状态为 connected 并触发 onConnected", () => {
    const { realtime, socket, io } = setup();
    const connected = vi.fn();
    realtime.onConnected(connected);

    realtime.start();
    realtime.start();
    expect(io).toHaveBeenCalledTimes(1);
    expect(realtime.getSnapshot().status).toBe("connecting");
    socket.open();
    expect(realtime.getSnapshot().status).toBe("connected");
    expect(connected).toHaveBeenCalledTimes(1);
    socket.fire("disconnect", "transport close");
    socket.open();
    expect(connected).toHaveBeenCalledTimes(2);
  });

  it("令牌被拒（401001）：刷新后手动重连；刷新后仍被拒则停止", async () => {
    const { realtime, socket, auth } = setup();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    realtime.start();

    socket.fire("connect_error", Object.assign(new Error("x"), { data: { code: ErrorCode.TOKEN_EXPIRED } }));
    await flush();
    expect(auth.refresh).toHaveBeenCalledTimes(1);
    expect(socket.connectCalls).toBe(2);

    socket.fire("connect_error", Object.assign(new Error("x"), { data: { code: ErrorCode.TOKEN_EXPIRED } }));
    await flush();
    expect(auth.refresh).toHaveBeenCalledTimes(2);
    socket.fire("connect_error", Object.assign(new Error("x"), { data: { code: ErrorCode.TOKEN_EXPIRED } }));
    await flush();
    expect(auth.refresh).toHaveBeenCalledTimes(2);
    expect(realtime.getSnapshot().status).toBe("idle");
    spy.mockRestore();
  });

  it("其他 connect_error（网络、服务未启动）交给自动重连，不刷新令牌", async () => {
    const { realtime, socket, auth } = setup();
    realtime.start();

    socket.fire("connect_error", new Error("xhr poll error"));
    await flush();

    expect(auth.refresh).not.toHaveBeenCalled();
    expect(socket.connectCalls).toBe(1);
  });

  it("服务端主动断开（令牌到期）：刷新后重连", async () => {
    const { realtime, socket, auth } = setup();
    realtime.start();
    socket.open();

    socket.fire("disconnect", "io server disconnect");
    await flush();

    expect(auth.refresh).toHaveBeenCalledTimes(1);
    expect(socket.connectCalls).toBe(2);
  });

  it("会话被吊销：刷新返回 AuthExpiredError 时停止，状态为 idle", async () => {
    const { realtime, socket, auth } = setup({
      refresh: vi.fn(async () => {
        throw new AuthExpiredError();
      }),
    });
    realtime.start();
    socket.open();

    socket.fire("disconnect", "io server disconnect");
    await flush();

    expect(auth.refresh).toHaveBeenCalled();
    expect(realtime.getSnapshot().status).toBe("idle");
    expect(socket.connectCalls).toBe(1);
  });

  it("网络中断交给自动重连，状态为 reconnecting，并清空 sendBuffer", () => {
    const { realtime, socket, auth } = setup();
    realtime.start();
    socket.open();
    socket.sendBuffer.push(["message.send"]);

    socket.fire("disconnect", "transport close");

    expect(realtime.getSnapshot().status).toBe("reconnecting");
    expect(socket.sendBuffer).toEqual([]);
    expect(auth.refresh).not.toHaveBeenCalled();
  });

  it("stop 后断开且不再重连", async () => {
    const { realtime, socket, auth } = setup();
    realtime.start();
    socket.open();

    realtime.stop();
    socket.fire("disconnect", "io server disconnect");
    await flush();

    expect(socket.disconnectCalls).toBe(1);
    expect(realtime.getSnapshot().status).toBe("idle");
    expect(auth.refresh).not.toHaveBeenCalled();
  });

  it("sendMessage：未连接立即抛 NetworkError，不 emit", async () => {
    const { realtime, socket } = setup();
    realtime.start();

    await expect(realtime.sendMessage({ conversationId: "c", clientMessageId: "m", content: "hi" })).rejects.toBeInstanceOf(NetworkError);
    expect(socket.emitted).toEqual([]);
  });

  it("sendMessage：ack 成功返回消息；超时抛 NetworkError；非 0 抛 ApiError", async () => {
    const { realtime, socket } = setup();
    realtime.start();
    socket.open();
    const body = { conversationId: "c", clientMessageId: "m", content: "hi" };

    socket.ackResult = { code: 0, data: { id: "1", seq: 3 }, msg: "ok", requestId: "r" };
    await expect(realtime.sendMessage(body)).resolves.toEqual({ id: "1", seq: 3 });
    expect(socket.emitted[0]).toEqual(["message.send", body]);

    socket.ackError = new Error("operation has timed out");
    await expect(realtime.sendMessage(body)).rejects.toBeInstanceOf(NetworkError);

    socket.ackError = null;
    socket.ackResult = { code: ErrorCode.TOO_MANY_REQUESTS, data: { retryAfter: 3 }, msg: "发送太频繁，请稍后再试", requestId: "r2" };
    const error = await realtime.sendMessage(body).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 429, code: ErrorCode.TOO_MANY_REQUESTS, message: "发送太频繁，请稍后再试", data: { retryAfter: 3 } });
  });

  it("服务端事件分发给订阅者，取消订阅后不再收到", () => {
    const { realtime, socket } = setup();
    const handler = vi.fn();
    realtime.start();
    const off = realtime.on("message.created", handler);

    socket.fire("message.created", { seq: 1 });
    off();
    socket.fire("message.created", { seq: 2 });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ seq: 1 });
  });
});

describe("wireRealtime", () => {
  function wire(status: "anonymous" | "authenticated" | "restoring" = "anonymous") {
    const authListeners = new Set<() => void>();
    let current = status;
    const auth = {
      getSnapshot: () => ({ status: current, user: null }),
      subscribe: (listener: () => void) => {
        authListeners.add(listener);
        return () => authListeners.delete(listener);
      },
    } as unknown as AuthSession;
    const handlers = new Map<string, (data: unknown) => void>();
    let connected = () => {};
    const realtime = {
      start: vi.fn(),
      stop: vi.fn(),
      on: vi.fn((event: string, handler: (data: unknown) => void) => {
        handlers.set(event, handler);
        return () => {};
      }),
      onConnected: vi.fn((handler: () => void) => {
        connected = handler;
        return () => {};
      }),
    };
    const conversationStore = { applyMessage: vi.fn(), applyEvent: vi.fn(), refresh: vi.fn(async () => {}) };
    const messageStore = { applyMessage: vi.fn(), catchUpAll: vi.fn(async () => {}) };
    const friendStore = { applyEvent: vi.fn(), refresh: vi.fn(async () => {}) };
    wireRealtime({ realtime, auth, conversationStore, messageStore, friendStore } as never);
    return {
      realtime,
      conversationStore,
      messageStore,
      friendStore,
      handlers,
      connected: () => connected(),
      setStatus(next: typeof current) {
        current = next;
        for (const listener of authListeners) listener();
      },
    };
  }

  it("登录后 start，退出后 stop；restoring 期间不动作", () => {
    const parts = wire("restoring");
    expect(parts.realtime.start).not.toHaveBeenCalled();
    expect(parts.realtime.stop).not.toHaveBeenCalled();

    parts.setStatus("authenticated");
    expect(parts.realtime.start).toHaveBeenCalledTimes(1);
    parts.setStatus("anonymous");
    expect(parts.realtime.stop).toHaveBeenCalledTimes(1);
  });

  it("各事件分发到对应 store", () => {
    const parts = wire();
    const message = { seq: 1 };
    parts.handlers.get("message.created")!(message);
    expect(parts.messageStore.applyMessage).toHaveBeenCalledWith(message);
    expect(parts.conversationStore.applyMessage).toHaveBeenCalledWith(message);

    parts.handlers.get("conversation.created")!({ id: "c" });
    expect(parts.conversationStore.applyEvent).toHaveBeenCalledWith({ event: "conversation.created", data: { id: "c" } });
    parts.handlers.get("friend.request.created")!({ id: "r" });
    expect(parts.friendStore.applyEvent).toHaveBeenCalledWith({ event: "friend.request.created", data: { id: "r" } });
    parts.handlers.get("friend.request.accepted")!({ request: {}, friend: {} });
    expect(parts.friendStore.applyEvent).toHaveBeenCalledWith({ event: "friend.request.accepted", data: { request: {}, friend: {} } });
  });

  it("每次连接成功都触发三个 store 的补齐", () => {
    const parts = wire();

    parts.connected();
    parts.connected();

    expect(parts.conversationStore.refresh).toHaveBeenCalledTimes(2);
    expect(parts.friendStore.refresh).toHaveBeenCalledTimes(2);
    expect(parts.messageStore.catchUpAll).toHaveBeenCalledTimes(2);
  });
});
