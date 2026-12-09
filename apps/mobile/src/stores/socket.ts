// 实时连接，对应 apps/web/src/stores/socket.ts：连接、断线重连、令牌刷新，收到事件后直接交给对应的 store。
// 登录后进入标签页时连接，切到后台断开、回到前台重连（技术方案 2.4 节）；退出登录时由统一入口断开。
import * as api from "@im-mall/api-client";
import type { ServerEventName, ServerEventPayloads } from "@im-mall/api-client";
import type { AppStateStatus } from "react-native";
import { io, type Socket } from "socket.io-client";
import { create } from "zustand";
import { realtimeEndpoint, registerStoreReset } from "../platform";
import { useAuthStore } from "./auth";
import { useConversationsStore } from "./conversations";

/** 断开超过 2 秒才显示断线提示：令牌到期时的计划内重连通常 2 秒内完成，不打扰用户。 */
const OFFLINE_NOTICE_DELAY_MS = 2000;
/** 令牌被拒绝后刷新并重连，最多连续这么多次，避免死循环。 */
const MAX_TOKEN_RETRIES = 2;
/** 连接被拒绝时，这几个错误码表示令牌有问题，刷新令牌后重连。 */
const TOKEN_ERROR_CODES: number[] = [api.ErrorCode.UNAUTHENTICATED, api.ErrorCode.TOKEN_EXPIRED, api.ErrorCode.TOKEN_INVALID];

type ServerEvents = { [E in ServerEventName]: (data: ServerEventPayloads[E]) => void };

/** 每次连上（包括首次连接和重连）：拉取断开期间错过的数据。后续 issue 在这里加上好友、已打开会话的消息、通知。 */
function onConnected() {
  useConversationsStore
    .getState()
    .refresh()
    .catch(() => {});
}

/** 服务端事件：直接交给对应的 store。后续 issue 在这里继续登记自己的事件（消息撤回、好友、通知、AI 等）。 */
function bindServerEvents(socket: Socket<ServerEvents>) {
  const conversations = useConversationsStore.getState;
  socket.on("message.created", message => conversations().receive(message));
  socket.on("conversation.created", summary => conversations().added(summary));
  socket.on("conversation.read", state => conversations().readElsewhere(state));
  socket.on("conversation.updated", data => conversations().updated(data.conversationId));
  socket.on("conversation.removed", data => conversations().removed(data.conversationId));
}

type SocketState = {
  status: "idle" | "connecting" | "connected" | "reconnecting";
  /** 断开超过 2 秒：界面显示“连接已断开”。 */
  disconnected: boolean;
  connect: () => void;
  disconnect: () => void;
  /** App 前后台切换：切到后台断开，回到前台且已登录时重连。 */
  appStateChanged: (state: AppStateStatus) => void;
};

export const useSocketStore = create<SocketState>()((set, get) => {
  let socket: Socket<ServerEvents> | null = null;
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
  async function refreshAndReconnect(current: Socket<ServerEvents>) {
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
    const current: Socket<ServerEvents> = io(realtimeEndpoint.url, {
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

  registerStoreReset(disconnect);

  return {
    status: "idle",
    disconnected: false,
    connect,
    disconnect,
    appStateChanged(state) {
      if (state === "background") disconnect();
      else if (state === "active" && useAuthStore.getState().status === "authenticated") connect();
    },
  };
});
