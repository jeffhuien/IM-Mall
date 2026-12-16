// 好友列表、在线状态与待处理申请数，对应 apps/web/src/stores/friends.ts。
// 操作成功后就地更新，返回 409000（本地状态与服务端不一致）时先刷新，再把错误抛给页面显示。
import * as api from "@im-mall/api-client";
import type { Friend, FriendRequest, FriendRequestDecision, UserBrief } from "@im-mall/api-client";
import { create } from "zustand";
import { isConflict } from "../errors";
import { registerStoreReset } from "../platform";
import { useConversationsStore } from "./conversations";

/** 与某人的私聊能否发送：删好友后锁住，重新成为好友后解开（服务端规则相同，这里不等下一次刷新）。 */
function setDirectCanSend(userId: string, canSend: boolean) {
  const { conversations, setCanSend } = useConversationsStore.getState();
  for (const item of conversations) if (item.type === "direct" && item.peer?.id === userId) setCanSend(item.id, canSend);
}

// 与服务端的 utf8mb4_0900_ai_ci 一样不区分大小写和重音；同名时按 id 排序。
const collator = new Intl.Collator(undefined, { sensitivity: "base" });
function byName(a: Friend, b: Friend): number {
  return collator.compare(a.displayName, b.displayName) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function asFriend(user: UserBrief, friendSince: string): Friend {
  return { id: user.id, username: user.username, displayName: user.displayName, avatarUrl: user.avatarUrl ?? null, isBot: user.isBot, friendSince, online: false };
}

type FriendsState = {
  status: "idle" | "loading" | "ready" | "error";
  /** 按昵称排序。 */
  friends: Friend[];
  /** 收到的待处理申请数，用于“联系人”标签和“新的朋友”的角标。 */
  pendingReceived: number;
  /** 拉取好友列表和待处理数。已加载过时刷新期间保留旧数据；并发调用共用同一次请求；失败时抛错交给调用方。 */
  refresh: () => Promise<void>;
  /** 发送好友申请。对方已向我申请过时直接成为好友（返回的 status 为 accepted）；409000 时先刷新再抛错。 */
  send: (toUserId: string, message: string) => Promise<FriendRequest>;
  /** 同意或拒绝收到的申请；409000 时先刷新再抛错。 */
  handle: (requestId: string, decision: FriendRequestDecision) => Promise<FriendRequest>;
  /** 删除好友。成功后从列表移除，并让与他的私聊不能再发送；409000 时先刷新再抛错。 */
  remove: (userId: string) => Promise<void>;
  /** 收到新的好友申请（实时事件 friend.request.created）。 */
  requestReceived: () => void;
  /** 自己发出的申请被对方同意（实时事件 friend.request.accepted）。 */
  requestAccepted: (friend: Friend) => void;
  /** 好友上线或离线（实时事件 presence.changed）。 */
  presenceChanged: (userId: string, online: boolean) => void;
};

const initialState = (): Pick<FriendsState, "status" | "friends" | "pendingReceived"> => ({ status: "idle", friends: [], pendingReceived: 0 });

export const useFriendsStore = create<FriendsState>()((set, get) => {
  let refreshing: Promise<void> | null = null;
  /** 退出登录时加一：旧账号还在途中的请求返回后丢弃，不写进新账号的列表。 */
  let generation = 0;

  registerStoreReset(() => {
    generation++;
    refreshing = null;
    set(initialState());
  });

  function decrementPending() {
    set(state => ({ pendingReceived: Math.max(0, state.pendingReceived - 1) }));
  }

  /** 409000：先和服务端对齐，再把错误抛给页面。 */
  async function syncOnConflict<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (isConflict(error))
        await get()
          .refresh()
          .catch(() => {});
      throw error;
    }
  }

  return {
    ...initialState(),

    refresh() {
      refreshing ??= (async () => {
        const started = generation;
        if (get().status !== "ready") set({ status: "loading" });
        try {
          const [list, count] = await Promise.all([api.listFriends(), api.pendingRequestCount()]);
          if (started !== generation) return;
          set({ friends: list.toSorted(byName), pendingReceived: count, status: "ready" });
        } catch (error) {
          if (started !== generation) return;
          if (get().status !== "ready") set({ status: "error" });
          throw error;
        }
      })().finally(() => {
        refreshing = null;
      });
      return refreshing;
    },

    send(toUserId, message) {
      return syncOnConflict(async () => {
        const request = await api.sendFriendRequest(toUserId, message);
        if (request.status === "accepted") {
          // 互相申请：对方发来的待处理申请也随之通过。
          get().requestAccepted(asFriend(request.addressee, request.handledAt ?? request.createdAt));
          decrementPending();
          get()
            .refresh()
            .catch(() => {}); // 取回新好友的在线状态
        }
        return request;
      });
    },

    handle(requestId, decision) {
      return syncOnConflict(async () => {
        const request = await api.handleFriendRequest(requestId, decision);
        decrementPending();
        if (request.status === "accepted") {
          get().requestAccepted(asFriend(request.requester, request.handledAt ?? request.createdAt));
          get()
            .refresh()
            .catch(() => {}); // 取回新好友的在线状态
        }
        return request;
      });
    },

    async remove(userId) {
      await syncOnConflict(() => api.removeFriend(userId));
      set(state => ({ friends: state.friends.filter(friend => friend.id !== userId) }));
      setDirectCanSend(userId, false);
    },

    requestReceived() {
      set(state => ({ pendingReceived: state.pendingReceived + 1 }));
    },

    requestAccepted(friend) {
      set(state => ({ friends: [...state.friends.filter(item => item.id !== friend.id), friend].toSorted(byName) }));
      setDirectCanSend(friend.id, true);
    },

    presenceChanged(userId, online) {
      set(state => ({ friends: state.friends.map(friend => (friend.id === userId ? { ...friend, online } : friend)) }));
    },
  };
});
