import * as api from "@im-mall/api-client";
import type { Ack, Message, SendMessageEvent, ServerEventName, ServerEventPayloads } from "@im-mall/api-client";
import { io, type Socket } from "socket.io-client";
import { realtimeEndpoint, showMessageNotification } from "~/platform";

/** 断开超过 2 秒才显示断线提示：令牌到期时的计划内重连通常 2 秒内完成，不打扰用户（P1-04 7.5 节）。 */
const OFFLINE_NOTICE_DELAY_MS = 2000;
/** 发送消息等待服务端确认的时间，超时按网络错误处理，可以用同一个 clientMessageId 重试。 */
const ACK_TIMEOUT_MS = 10_000;
/** 令牌被拒绝后刷新并重连，最多连续这么多次，避免死循环。 */
const MAX_TOKEN_RETRIES = 2;
/** 连接被拒绝时，这几个错误码表示令牌有问题，刷新令牌后重连。 */
const TOKEN_ERROR_CODES: number[] = [api.ErrorCode.UNAUTHENTICATED, api.ErrorCode.TOKEN_EXPIRED, api.ErrorCode.TOKEN_INVALID];

type ServerEvents = { [E in ServerEventName]: (data: ServerEventPayloads[E]) => void };
type ClientEvents = { "message.send": (payload: SendMessageEvent, ack: (reply: Ack<Message>) => void) => void };

/** 每次连上（包括首次连接和重连）：拉取断开期间错过的数据。 */
function onConnected() {
  useConversationsStore()
    .refresh()
    .catch(() => {});
  useFriendsStore()
    .refresh()
    .catch(() => {});
  void useMessagesStore().catchUpAll(useConversationsStore().lastOpenedId);
  void useNotificationsStore().refresh();
}

/** 别人发来的新消息：交给 platform 弹系统通知（桌面端在窗口不在前台时才弹，Web 端不弹）。 */
function notifyIncoming(message: Message) {
  if (message.sender.id === useAuthStore().user?.id) return;
  const conversation = useConversationsStore().conversations.find(item => item.id === message.conversationId);
  const sender = message.sender.displayName;
  const inGroup = conversation?.type === "group";
  showMessageNotification({
    conversationId: message.conversationId,
    title: inGroup ? (conversation.title ?? "群聊") : sender,
    body: inGroup ? `${sender}：${messagePreview(message)}` : messagePreview(message),
  });
}

/**
 * 实时连接（docs/design/P1-04 第 7 节）：连接、断线重连、令牌刷新，收到事件后直接交给对应的 store。
 * 进入登录后的页面时由 AppShell 调用 connect()；退出登录会重新加载页面，连接随之断开。
 */
export const useSocketStore = defineStore("socket", () => {
  const status = ref<"idle" | "connecting" | "connected" | "reconnecting">("idle");
  /** 断开超过 2 秒：显示“连接已断开，正在重连…”。 */
  const disconnected = ref(false);

  let socket: Socket<ServerEvents, ClientEvents> | null = null;
  let tokenRetries = 0;
  let offlineTimer: ReturnType<typeof setTimeout> | undefined;

  watch(status, value => {
    if (value === "connecting" || value === "reconnecting") {
      offlineTimer ??= setTimeout(() => (disconnected.value = true), OFFLINE_NOTICE_DELAY_MS);
    } else {
      clearTimeout(offlineTimer);
      offlineTimer = undefined;
      disconnected.value = false;
    }
  });

  /** 令牌过期或被拒绝时，服务端会断开连接且不会自动重连：刷新令牌后手动重连。 */
  async function refreshAndReconnect() {
    if (tokenRetries >= MAX_TOKEN_RETRIES) {
      console.error("实时连接的令牌被连续拒绝，已停止重连");
      disconnect();
      return;
    }
    tokenRetries++;
    status.value = "reconnecting";
    try {
      await api.refresh();
    } catch (error) {
      // 登录已失效：api-client 已通知 auth store，页面会重新加载，不再重连。
      if (error instanceof api.AuthExpiredError) return;
      // 网络问题：这次不计数，照常重连。
      tokenRetries--;
    }
    socket?.connect();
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
      status.value = "connected";
      onConnected();
    });
    current.on("connect_error", (error: Error & { data?: { code?: number } }) => {
      if (error.data?.code !== undefined && TOKEN_ERROR_CODES.includes(error.data.code)) void refreshAndReconnect();
      else status.value = "reconnecting"; // 其他原因（网络、服务器重启）：socket.io 会自动重连
    });
    current.on("disconnect", reason => {
      // 不让断线期间的 emit 在重连后补发（PRD 3.7：不做离线发送队列）。
      current.sendBuffer.length = 0;
      if (reason === "io server disconnect") void refreshAndReconnect();
      else if (reason !== "io client disconnect") status.value = "reconnecting";
    });

    // 服务端事件：直接交给对应的 store。
    current.on("message.created", message => {
      useMessagesStore().receive(message);
      useConversationsStore().receive(message);
      if (message.sender.isBot) useAiStore().messageArrived(message);
      notifyIncoming(message);
    });
    current.on("message.recalled", message => {
      useMessagesStore().applyRecall(message);
      useConversationsStore().applyRecall(message);
    });
    current.on("conversation.created", summary => useConversationsStore().added(summary));
    current.on("conversation.read", state => useConversationsStore().readElsewhere(state));
    current.on("conversation.updated", data => useConversationsStore().updated(data.conversationId));
    current.on("conversation.removed", data => useConversationsStore().removed(data.conversationId));
    current.on("friend.request.created", () => useFriendsStore().requestReceived());
    current.on("friend.request.accepted", data => useFriendsStore().requestAccepted(data.friend));
    current.on("presence.changed", data => useFriendsStore().presenceChanged(data.userId, data.online));
    current.on("notification.created", data => useNotificationsStore().received(data.notification, data.unreadCount));
    current.on("notification.read", data => useNotificationsStore().readElsewhere(data.ids, data.unreadCount));
    current.on("ai.reply.started", data => useAiStore().started(data));
    current.on("ai.reply.delta", data => useAiStore().delta(data));
    current.on("ai.reply.failed", data => useAiStore().failed(data));
    current.on("ai.agent.progress", data => useAiStore().progress(data));
    current.on("ai.action.updated", data => useMessagesStore().applyAction(data));
    // 令牌过期（401001）或登录会话被吊销（401002）时服务端先发 error 再断开，由上面的 disconnect 处理。

    status.value = "connecting";
    current.connect();
  }

  function disconnect() {
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
    status.value = "idle";
  }

  /** 发送消息并等待服务端确认。未连接、超时或中途断开抛 NetworkError；服务端拒绝抛 ApiError。 */
  async function sendMessage(body: SendMessageEvent): Promise<Message> {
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

  return { status, disconnected, connect, disconnect, sendMessage };
});
