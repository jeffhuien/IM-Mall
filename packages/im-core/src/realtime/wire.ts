import type { AuthSession } from "../auth/session";
import type { ConversationStore } from "../conversations/store";
import type { MessageStore } from "../conversations/messages";
import type { FriendStore } from "../friends/store";
import type { RealtimeConnection } from "./connection";

/**
 * 把实时连接与登录态、各 store 接起来（docs/design/P1-04 7.2 节），各平台共用，在应用启动时调用一次。
 * 返回取消全部接线的函数（测试用）。
 */
export function wireRealtime(parts: { realtime: RealtimeConnection; auth: AuthSession; conversationStore: ConversationStore; messageStore: MessageStore; friendStore: FriendStore }): () => void {
  const { realtime, auth, conversationStore, messageStore, friendStore } = parts;

  function syncWithAuth() {
    if (auth.getSnapshot().status === "authenticated") realtime.start();
    else if (auth.getSnapshot().status === "anonymous") realtime.stop();
  }
  syncWithAuth();

  const offs = [
    auth.subscribe(syncWithAuth),
    realtime.on("message.created", message => {
      messageStore.applyMessage(message);
      conversationStore.applyMessage(message);
    }),
    realtime.on("conversation.created", data => conversationStore.applyEvent({ event: "conversation.created", data })),
    realtime.on("friend.request.created", data => friendStore.applyEvent({ event: "friend.request.created", data })),
    realtime.on("friend.request.accepted", data => friendStore.applyEvent({ event: "friend.request.accepted", data })),
    // 首次连接也补齐：页面的 REST 加载与连接建立之间收到的消息，靠这一次取回。各 store 的 refresh 合并并发请求。
    realtime.onConnected(() => {
      conversationStore.refresh().catch(() => {});
      friendStore.refresh().catch(() => {});
      void messageStore.catchUpAll();
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
