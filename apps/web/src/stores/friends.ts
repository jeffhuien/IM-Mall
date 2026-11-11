import { friendStore } from "~/api/client";

/**
 * 好友列表与待处理申请数（docs/design/P1-03 7.1 节）。逻辑在 packages/im-core 的 FriendStore 中
 * （就地更新、409 时对齐、退出登录时清空）；这个 store 只把它的快照同步为响应式状态，并转发操作。
 *
 * 状态只由 FriendStore 的订阅更新，组件不要直接修改。
 */
export const useFriendsStore = defineStore("friends", () => {
  const initial = friendStore.getSnapshot();
  const status = ref(initial.status);
  // 快照中的数组不可变，变化时整体替换，用 shallowRef 即可。
  const friends = shallowRef(initial.friends);
  const pendingReceived = ref(initial.pendingReceived);

  // 每个 pinia 实例只订阅一次，应用存续期间不取消。
  friendStore.subscribe(() => {
    const snapshot = friendStore.getSnapshot();
    status.value = snapshot.status;
    friends.value = snapshot.friends;
    pendingReceived.value = snapshot.pendingReceived;
  });

  return {
    status,
    friends,
    pendingReceived,
    refresh: friendStore.refresh,
    send: friendStore.send,
    handle: friendStore.handle,
    remove: friendStore.remove,
  };
});
