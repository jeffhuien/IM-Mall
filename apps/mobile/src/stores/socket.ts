// 实时连接，对应 apps/web/src/stores/socket.ts：连接、断线重连、令牌刷新，收到事件后直接交给对应的 store。
// 登录后进入标签页时连接，切到后台断开、回到前台重连（技术方案 2.4 节）；退出登录时由统一入口断开。
import * as api from "@im-mall/api-client";
import type { Ack, Message, SendMessageEvent, ServerEventName, ServerEventPayloads } from "@im-mall/api-client";
import type { AppStateStatus } from "react-native";
import { io, type Socket } from "socket.io-client";
import { create } from "zustand";
import { realtimeEndpoint, registerStoreReset } from "../platform";
import { useAiStore } from "./ai";
import { useAuthStore } from "./auth";
import { useConversationsStore } from "./conversations";
import { useFriendsStore } from "./friends";
import { useMessagesStore } from "./messages";
import { useNotificationsStore } from "./notifications";

/** 断开超过 2 秒才显示断线提示：令牌到期时的计划内重连通常 2 秒内完成，不打扰用户。 */
const OFFLINE_NOTICE_DELAY_MS = 2000;
/** 发送消息等待服务端确认的时间，超时按网络错误处理，可以用同一个 clientMessageId 重试。 */
const ACK_TIMEOUT_MS = 10_000;
/** 发送前最多等连接这么久：系统文件选择器会让 App 进入后台、连接被断开，选完回来时还没重连好。 */
const CONNECT_WAIT_MS = 5000;
/** 令牌被拒绝后刷新并重连，最多连续这么多次，避免死循环。 */
const MAX_TOKEN_RETRIES = 2;
/** 连接被拒绝时，这几个错误码表示令牌有问题，刷新令牌后重连。 */
const TOKEN_ERROR_CODES: number[] = [api.ErrorCode.UNAUTHENTICATED, api.ErrorCode.TOKEN_EXPIRED, api.ErrorCode.TOKEN_INVALID];

type ServerEvents = { [E in ServerEventName]: (data: ServerEventPayloads[E]) => void };
type ClientEvents = { "message.send": (payload: SendMessageEvent, ack: (reply: Ack<Message>) => void) => void };

/** 每次连上（包括首次连接、重连和回到前台）：拉取断开期间错过的数据。 */
function onConnected() {
  // 断线期间可能错过了 AI 回复的流式文字和正式消息：丢掉临时气泡。
  useAiStore.getState().clearStreaming();
  // 读取功能开关（通知、AI 助手）和通知未读数。
  void useNotificationsStore.getState().refresh();
  useConversationsStore
    .getState()
    .refresh()
    .catch(() => {});
  // 对方删除好友不会通知，断线期间的好友变化和在线状态也靠这次刷新补上。
  useFriendsStore
    .getState()
    .refresh()
    .catch(() => {});
  void useMessagesStore.getState().catchUpAll(useMessagesStore.getState().viewingId);
}

/** 服务端事件：直接交给对应的 store。 */
function bindServerEvents(socket: Socket<ServerEvents, ClientEvents>) {
  const conversations = useConversationsStore.getState;
  socket.on("message.created", message => {
    useMessagesStore.getState().receive(message);
    conversations().receive(message);
    if (message.sender.isBot) useAiStore.getState().messageArrived(message);
  });
  socket.on("message.recalled", message => {
    useMessagesStore.getState().applyRecall(message);
    conversations().applyRecall(message);
  });
  socket.on("conversation.created", summary => conversations().added(summary));
  socket.on("conversation.read", state => conversations().readElsewhere(state));
  socket.on("conversation.updated", data => conversations().updated(data.conversationId));
  socket.on("conversation.removed", data => conversations().removed(data.conversationId));
  socket.on("friend.request.created", () => useFriendsStore.getState().requestReceived());
  socket.on("friend.request.accepted", data => useFriendsStore.getState().requestAccepted(data.friend));
  socket.on("presence.changed", data => useFriendsStore.getState().presenceChanged(data.userId, data.online));
  socket.on("notification.created", data => useNotificationsStore.getState().received(data.notification, data.unreadCount));
  socket.on("notification.read", data => useNotificationsStore.getState().readElsewhere(data.ids, data.unreadCount));
  socket.on("ai.reply.started", data => useAiStore.getState().started(data));
  socket.on("ai.reply.delta", data => useAiStore.getState().delta(data));
  socket.on("ai.reply.failed", data => useAiStore.getState().failed(data));
  socket.on("ai.agent.progress", data => useAiStore.getState().progress(data));
  socket.on("ai.action.updated", data => useMessagesStore.getState().applyAction(data));
}

type SocketState = {
  status: "idle" | "connecting" | "connected" | "reconnecting";
  /** 断开超过 2 秒：界面显示“连接已断开”。 */
  disconnected: boolean;
  connect: () => void;
  /** 发送消息并等待服务端确认。等连接最多 5 秒；仍未连接、超时或中途断开抛 NetworkError；服务端拒绝抛 ApiError。 */
  sendMessage: (body: SendMessageEvent) => Promise<Message>;
  disconnect: () => void;
  /** App 前后台切换：切到后台断开，回到前台且已登录时重连。 */
  appStateChanged: (state: AppStateStatus) => void;
};

export const useSocketStore = create<SocketState>()((set, get) => {
  let socket: Socket<ServerEvents, ClientEvents> | null = null;
  let tokenRetries = 0;
  let offlineTimer: ReturnType<typeof setTimeout> | undefined;

  function setStatus(status: SocketState["status"]) {
    if (status === "connecting" || status === "reconnecting") {
      offlineTimer ??= setTimeout(() => set({ disconnected: true }), OFFLINE_NOTICE_DELAY_MS);
      set({ status });
    } else {
      clearTimeout(offlineTimer);
      offlineTimer = undefined;
      set({ status, disconnected: false });
    }
  }

  /** 令牌过期或被拒绝时，服务端会断开连接且不会自动重连：刷新令牌后手动重连。 */
  async function refreshAndReconnect(current: Socket<ServerEvents, ClientEvents>) {
    if (tokenRetries >= MAX_TOKEN_RETRIES) {
      console.error("实时连接的令牌被连续拒绝，已停止重连");
      get().disconnect();
      return;
    }
    tokenRetries++;
    setStatus("reconnecting");
    try {
      await api.refresh();
    } catch (error) {
      // 登录已失效：api-client 已通知 auth store，会走退出流程，不再重连。
      if (error instanceof api.AuthExpiredError) return;
      // 网络问题：这次不计数，照常重连。
      tokenRetries--;
    }
    // 刷新期间可能已经断开或换了连接。
    if (socket === current) current.connect();
  }

  function connect() {
    if (socket) return;
    tokenRetries = 0;
    const current: Socket<ServerEvents, ClientEvents> = io(realtimeEndpoint.url, {
      path: realtimeEndpoint.path,
      transports: ["websocket"],
      autoConnect: false,
      // 每次（重新）连接时读取最新的 access token，快过期时 getAccessToken 会先刷新。
      auth: cb => {
        api.getAccessToken().then(
          token => cb({ token }),
          () => cb({}),
        );
      },
    });
    socket = current;

    current.on("connect", () => {
      tokenRetries = 0;
      setStatus("connected");
      onConnected();
    });
    current.on("connect_error", (error: Error & { data?: { code?: number } }) => {
      if (error.data?.code !== undefined && TOKEN_ERROR_CODES.includes(error.data.code)) void refreshAndReconnect(current);
      else setStatus("reconnecting"); // 其他原因（网络、服务器重启）：socket.io 会自动重连
    });
    current.on("disconnect", reason => {
      // 不让断线期间的 emit 在重连后补发：不做离线发送队列，失败的消息由用户点“重试”。
      current.sendBuffer.length = 0;
      if (reason === "io server disconnect") void refreshAndReconnect(current);
      else if (reason !== "io client disconnect") setStatus("reconnecting");
    });
    bindServerEvents(current);

    setStatus("connecting");
    current.connect();
  }

  function disconnect() {
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
    setStatus("idle");
  }

  /** 已连接立即返回；否则等它连上，超时返回 false。 */
  function waitConnected(): Promise<boolean> {
    if (socket?.connected) return Promise.resolve(true);
    return new Promise(resolve => {
      const finish = (connected: boolean) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(connected);
      };
      const unsubscribe = useSocketStore.subscribe(state => state.status === "connected" && finish(true));
      const timer = setTimeout(() => finish(false), CONNECT_WAIT_MS);
    });
  }

  async function sendMessage(body: SendMessageEvent): Promise<Message> {
    await waitConnected();
    if (!socket?.connected) throw new api.NetworkError({ cause: new Error("未连接，消息未发送") });
    let reply: Ack<Message>;
    try {
      reply = await socket.timeout(ACK_TIMEOUT_MS).emitWithAck("message.send", body);
    } catch (error) {
      throw new api.NetworkError({ cause: error });
    }
    if (reply.code !== api.ErrorCode.OK || !reply.data) throw new api.ApiError(Math.floor(reply.code / 1000), reply.code, reply.msg, reply.data, reply.requestId);
    return reply.data;
  }

  registerStoreReset(disconnect);

  return {
    status: "idle",
    disconnected: false,
    connect,
    sendMessage,
    disconnect,
    appStateChanged(state) {
      if (state === "background") disconnect();
      else if (state === "active" && useAuthStore.getState().status === "authenticated") connect();
    },
  };
});
