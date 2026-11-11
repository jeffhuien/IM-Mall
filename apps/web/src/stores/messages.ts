import type { MessagesSnapshot } from "@im-mall/im-core";
import { messageStore } from "~/api/client";

/**
 * 各会话的消息与发送状态（docs/design/P1-04 7.3 节）。去重、缺口补齐、发送状态对账都在 im-core 的
 * MessageStore 中，Vue 组件不重复实现；这个 store 按会话订阅它的快照并同步为响应式状态。
 */
export const useMessagesStore = defineStore("messages", () => {
  const snapshots = shallowRef<Record<string, MessagesSnapshot>>({});
  const subscribed = new Set<string>();

  /** 每个会话只订阅一次，应用存续期间不取消；退出登录时 MessageStore.clear 会通知回到初始状态。 */
  function watchConversation(id: string) {
    if (subscribed.has(id)) return;
    subscribed.add(id);
    messageStore.subscribe(id, () => {
      snapshots.value = { ...snapshots.value, [id]: messageStore.getSnapshot(id) };
    });
  }

  /** 读取某个会话的快照；读取时才订阅，所以放进 computed 里使用即可。 */
  function snapshotOf(id: string | null): MessagesSnapshot {
    if (!id) return messageStore.getSnapshot("");
    watchConversation(id);
    return snapshots.value[id] ?? messageStore.getSnapshot(id);
  }

  return {
    snapshotOf,
    open: (id: string) => {
      watchConversation(id);
      return messageStore.open(id);
    },
    loadOlder: (id: string) => messageStore.loadOlder(id),
    catchUp: (id: string) => messageStore.catchUp(id),
    send: (id: string, content: string) => {
      watchConversation(id);
      messageStore.send(id, content);
    },
    retry: (id: string, clientMessageId: string) => messageStore.retry(id, clientMessageId),
    discard: (id: string, clientMessageId: string) => messageStore.discard(id, clientMessageId),
  };
});
