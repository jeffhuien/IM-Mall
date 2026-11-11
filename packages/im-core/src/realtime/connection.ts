import { type Ack, ErrorCode, type SendMessageEvent, type ServerEventName, type ServerEventPayloads } from "@im-mall/api-client";
import { io as defaultIo, type Socket } from "socket.io-client";
import type { AuthSession } from "../auth/session";
import type { Message } from "../conversations/api";
import { ApiError, AuthExpiredError, NetworkError } from "../http/errors";

export type RealtimeStatus = "idle" | "connecting" | "connected" | "reconnecting";

export interface RealtimeSnapshot {
  status: RealtimeStatus;
}

export type ServerEventHandlers = { [E in ServerEventName]: (data: ServerEventPayloads[E]) => void };

export interface RealtimeConnection {
  subscribe(listener: () => void): () => void;
  /** 状态不变时返回同一引用。 */
  getSnapshot(): RealtimeSnapshot;
  /** 登录后调用，重复调用无效果。 */
  start(): void;
  /** 退出时调用：断开，不再重连。 */
  stop(): void;
  /** 未连接、ack 超时或中途断开抛 NetworkError；服务端拒绝抛 ApiError。成功返回服务端写入的消息。 */
  sendMessage(body: SendMessageEvent): Promise<Message>;
  on<E extends ServerEventName>(event: E, handler: ServerEventHandlers[E]): () => void;
  /** 每次连接成功（含首次和重连）；用于按 seq 补齐。 */
  onConnected(handler: () => void): () => void;
}

/** 发送消息等待 ack 的时间，超过后按网络错误处理，可用同一 clientMessageId 重试。 */
const ACK_TIMEOUT_MS = 10_000;
/** 令牌被服务端拒绝后，刷新并重连的最大连续次数；之后仍被拒就停止，避免死循环。 */
const MAX_TOKEN_RETRIES = 2;

const TOKEN_CODES: number[] = [ErrorCode.UNAUTHENTICATED, ErrorCode.TOKEN_EXPIRED, ErrorCode.TOKEN_INVALID];

export function createRealtimeConnection(options: {
  /** Web 为 location.origin；桌面端为 API 所在的源。 */
  url: string;
  /** "/api/socket.io"。 */
  path: string;
  auth: AuthSession;
  /** 测试注入假实现。 */
  io?: typeof defaultIo;
}): RealtimeConnection {
  const { auth, url, path } = options;
  const connect = options.io ?? defaultIo;
  const listeners = new Set<() => void>();
  const connectedHandlers = new Set<() => void>();
  const eventHandlers = new Map<ServerEventName, Set<(data: never) => void>>();
  let snapshot: RealtimeSnapshot = { status: "idle" };
  let socket: Socket | null = null;
  // stop() 与 start() 之间递增；异步刷新令牌完成时若已变化，不再重连。
  let generation = 0;
  let tokenRetries = 0;

  function setStatus(status: RealtimeStatus) {
    if (snapshot.status === status) return;
    snapshot = { status };
    for (const listener of listeners) listener();
  }

  /** 服务端主动断开或拒绝连接不会触发自动重连：刷新令牌后手动连接。 */
  async function refreshAndReconnect(mine: number) {
    if (tokenRetries >= MAX_TOKEN_RETRIES) {
      console.error("实时连接的令牌被连续拒绝，已停止重连");
      stop();
      return;
    }
    tokenRetries++;
    setStatus("reconnecting");
    try {
      await auth.refresh();
    } catch (error) {
      // 令牌被拒绝（含会话被吊销）：AuthSession 已转为 anonymous，应用回到登录页。
      if (error instanceof AuthExpiredError) {
        if (mine === generation) stop();
        return;
      }
      // 网络问题：稍后重试，计数不变。
      tokenRetries--;
    }
    if (mine === generation) socket?.connect();
  }

  function start() {
    if (socket) return;
    const mine = ++generation;
    tokenRetries = 0;
    const current = connect(url, {
      path,
      transports: ["websocket"],
      autoConnect: false,
      reconnection: true,
      // 每次（重新）连接时读取最新的 access token，快过期时 getAccessToken 会先刷新。
      auth: cb => {
        auth.getAccessToken().then(
          token => cb({ token }),
          () => cb({}),
        );
      },
    });
    socket = current;

    current.on("connect", () => {
      tokenRetries = 0;
      setStatus("connected");
      for (const handler of connectedHandlers) handler();
    });
    current.on("connect_error", (error: Error & { data?: { code?: number } }) => {
      if (error.data?.code !== undefined && TOKEN_CODES.includes(error.data.code)) void refreshAndReconnect(mine);
      else setStatus(snapshot.status === "idle" ? "connecting" : "reconnecting");
    });
    current.on("disconnect", reason => {
      // 不让断线期间的 emit 在重连后补发（PRD 3.7：不实现离线发送队列）。
      current.sendBuffer.length = 0;
      if (mine !== generation) return;
      // io server disconnect：令牌到期或会话被吊销，随后刷新令牌重连；其他原因交给自动重连。
      if (reason === "io server disconnect") void refreshAndReconnect(mine);
      else if (reason !== "io client disconnect") setStatus("reconnecting");
    });
    // 令牌过期（401001）或会话被吊销（401002）的 error 事件之后服务端会断开连接，由 disconnect 处理。
    for (const event of ["message.created", "conversation.created", "friend.request.created", "friend.request.accepted", "error"] as const) {
      current.on(event, (data: unknown) => {
        for (const handler of eventHandlers.get(event) ?? []) (handler as (data: unknown) => void)(data);
      });
    }

    setStatus("connecting");
    current.connect();
  }

  function stop() {
    generation++;
    const current = socket;
    socket = null;
    if (current) {
      current.sendBuffer.length = 0;
      current.removeAllListeners();
      current.disconnect();
    }
    setStatus("idle");
  }

  async function sendMessage(body: SendMessageEvent): Promise<Message> {
    if (!socket?.connected) throw new NetworkError({ cause: new Error("未连接，消息未发送") });
    let reply: Ack<Message>;
    try {
      // 超时或连接中途断开都会 reject。
      reply = (await socket.timeout(ACK_TIMEOUT_MS).emitWithAck("message.send", body)) as Ack<Message>;
    } catch (error) {
      throw new NetworkError({ cause: error });
    }
    if (reply.code !== ErrorCode.OK || !reply.data) throw new ApiError(Math.floor(reply.code / 1000), reply.code, reply.msg, reply.data, reply.requestId);
    return reply.data;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    start,
    stop,
    sendMessage,
    on(event, handler) {
      const set = eventHandlers.get(event) ?? new Set();
      eventHandlers.set(event, set);
      set.add(handler as (data: never) => void);
      return () => set.delete(handler as (data: never) => void);
    },
    onConnected(handler) {
      connectedHandlers.add(handler);
      return () => connectedHandlers.delete(handler);
    },
  };
}
