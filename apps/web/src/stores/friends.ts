import * as api from "@im-mall/api-client";
import type { Friend, FriendRequestDecision, UserBrief } from "@im-mall/api-client";

// 与服务端的 utf8mb4_0900_ai_ci 一样不区分大小写和重音；同名时按 id 排序。
const collator = new Intl.Collator(undefined, { sensitivity: "base" });
function byName(a: Friend, b: Friend): number {
  return collator.compare(a.displayName, b.displayName) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function asFriend(user: UserBrief, friendSince: string): Friend {
  return { id: user.id, username: user.username, displayName: user.displayName, avatarUrl: user.avatarUrl ?? null, isBot: user.isBot, friendSince, online: false };
}

/**
 * 好友列表、在线状态与收到的待处理申请数（docs/design/P1-03 7.1 节、P1-04 2.12 节）。
 * 操作成功后就地更新，不等重新拉取；返回 409000（本地状态与服务端不一致）时先刷新，再把错误抛给页面显示。
 */
export const useFriendsStore = defineStore("friends", () => {
  const status = ref<"idle" | "loading" | "ready" | "error">("idle");
  /** 按昵称排序。 */
  const friends = ref<Friend[]>([]);
  /** 收到的待处理申请数，用于导航栏角标。 */
  const pendingReceived = ref(0);
  /** 在线好友的 ID：列表加载时由服务端给出，之后随 presence.changed 更新。 */
  const onlineIds = computed(() => new Set(friends.value.filter(friend => friend.online).map(friend => friend.id)));

  /** 进行中的刷新：并发调用共用这一次请求。 */
  let refreshing: Promise<void> | null = null;

  /** 拉取好友列表和待处理数。已加载过时，刷新期间保留旧数据，失败也只把错误交给调用方。 */
  function refresh(): Promise<void> {
    refreshing ??= (async () => {
      if (status.value !== "ready") status.value = "loading";
      try {
        const [list, count] = await Promise.all([api.listFriends(), api.pendingRequestCount()]);
        friends.value = list.toSorted(byName);
        pendingReceived.value = count;
        status.value = "ready";
      } catch (error) {
        if (status.value !== "ready") status.value = "error";
        throw error;
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  function addFriend(friend: Friend) {
    friends.value = [...friends.value.filter(item => item.id !== friend.id), friend].toSorted(byName);
    // 重新成为好友：删好友时锁住的私聊改回可以发送（服务端规则相同，这里不等下一次刷新）。
    const { conversations, setCanSend } = useConversationsStore();
    for (const item of conversations) if (item.type === "direct" && item.peer?.id === friend.id) setCanSend(item.id, true);
  }

  function decrementPending() {
    pendingReceived.value = Math.max(0, pendingReceived.value - 1);
  }

  /** 409000：先和服务端对齐，再把错误抛给页面。 */
  async function syncOnConflict<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof api.ApiError && error.code === api.ErrorCode.CONFLICT) await refresh().catch(() => {});
      throw error;
    }
  }

  /** 发送好友申请。对方已向我申请过时直接成为好友（返回的 status 为 accepted）。 */
  function send(toUserId: string, message: string) {
    return syncOnConflict(async () => {
      const request = await api.sendFriendRequest(toUserId, message);
      if (request.status === "accepted") {
        // 互相申请：对方发来的待处理申请也随之通过。
        addFriend(asFriend(request.addressee, request.handledAt ?? request.createdAt));
        decrementPending();
        refresh().catch(() => {}); // 取回新好友的在线状态
      }
      return request;
    });
  }

  /** 同意或拒绝收到的申请。 */
  function handle(requestId: string, decision: FriendRequestDecision) {
    return syncOnConflict(async () => {
      const request = await api.handleFriendRequest(requestId, decision);
      decrementPending();
      if (request.status === "accepted") {
        addFriend(asFriend(request.requester, request.handledAt ?? request.createdAt));
        refresh().catch(() => {}); // 取回新好友的在线状态
      }
      return request;
    });
  }

  function remove(userId: string) {
    return syncOnConflict(async () => {
      await api.removeFriend(userId);
      friends.value = friends.value.filter(friend => friend.id !== userId);
    });
  }

  /** 收到新的好友申请（实时事件 friend.request.created）。 */
  function requestReceived() {
    pendingReceived.value++;
  }

  /** 自己发出的申请被对方同意（实时事件 friend.request.accepted）。 */
  function requestAccepted(friend: Friend) {
    addFriend(friend);
  }

  /** 好友上线或离线（实时事件 presence.changed）。 */
  function presenceChanged(userId: string, online: boolean) {
    const friend = friends.value.find(item => item.id === userId);
    if (friend) friend.online = online;
  }

  return { status, friends, pendingReceived, onlineIds, refresh, send, handle, remove, requestReceived, requestAccepted, presenceChanged };
});
