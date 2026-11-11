import { conversationStore } from "~/api/client";

/**
 * 会话列表（docs/design/P1-04 7.3 节）。逻辑在 packages/im-core 的 ConversationStore 中（排序、摘要、
 * 新消息更新、未知会话时刷新）；这个 store 只把它的快照同步为响应式状态，并转发操作。
 */
export const useConversationsStore = defineStore("conversations", () => {
  const initial = conversationStore.getSnapshot();
  const status = ref(initial.status);
  const conversations = shallowRef(initial.conversations);

  conversationStore.subscribe(() => {
    const snapshot = conversationStore.getSnapshot();
    status.value = snapshot.status;
    conversations.value = snapshot.conversations;
  });

  return {
    status,
    conversations,
    refresh: conversationStore.refresh,
    openDirect: conversationStore.openDirect,
    createGroup: conversationStore.createGroup,
  };
});
