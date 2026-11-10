import { ErrorCode, type FriendEvent } from "@im-mall/api-client";
import { ApiError } from "../http/errors";
import type { Friend, FriendRequest, FriendRequestDecision, FriendsApi, UserBrief } from "./api";

export interface FriendSnapshot {
  status: "idle" | "loading" | "ready" | "error";
  /** 按昵称排序。 */
  friends: Friend[];
  /** 收到的待处理申请数，用于导航角标。 */
  pendingReceived: number;
}

export interface FriendStore {
  subscribe(listener: () => void): () => void;
  /** 状态不变时返回同一引用。 */
  getSnapshot(): FriendSnapshot;
  /** 并行拉取好友列表与待处理数；并发调用共享同一次请求。已加载过时刷新期间 status 保持 ready。 */
  refresh(): Promise<void>;
  /** 返回 accepted（互相申请自动通过）时把对方加入列表。 */
  send(toUserId: string, message: string): Promise<FriendRequest>;
  handle(requestId: string, status: FriendRequestDecision): Promise<FriendRequest>;
  remove(userId: string): Promise<void>;
  /** 供实时连接（P1-04）调用。 */
  applyEvent(event: FriendEvent): void;
  /** 退出登录时调用：清空状态，丢弃进行中的刷新结果。 */
  clear(): void;
}

const IDLE: FriendSnapshot = { status: "idle", friends: [], pendingReceived: 0 };

// 与服务端的 utf8mb4_0900_ai_ci 一样不区分大小写和重音；同名时按 id 排序。
const collator = new Intl.Collator(undefined, { sensitivity: "base" });

function compareFriends(a: Friend, b: Friend): number {
  return collator.compare(a.displayName, b.displayName) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function sameFriends(a: Friend[], b: Friend[]): boolean {
  return (
    a.length === b.length &&
    a.every((friend, i) => {
      const other = b[i]!;
      return friend.id === other.id && friend.username === other.username && friend.displayName === other.displayName && friend.friendSince === other.friendSince;
    })
  );
}

function asFriend(user: UserBrief, friendSince: string): Friend {
  return { id: user.id, username: user.username, displayName: user.displayName, friendSince };
}

/**
 * 好友列表与待处理数的状态（docs/design/P1-03 7.1 节）。操作成功后就地更新，不等重新拉取；
 * 返回 409000 时先 refresh 与服务端对齐，再把错误抛给界面。不依赖任何平台全局对象。
 */
export function createFriendStore(api: FriendsApi): FriendStore {
  const listeners = new Set<() => void>();
  let snapshot: FriendSnapshot = IDLE;
  let inflight: Promise<void> | null = null;
  // clear() 时递增；进行中的刷新完成时若已变化，丢弃结果，避免退出后又写回上一个用户的好友。
  let generation = 0;

  function update(patch: Partial<FriendSnapshot>) {
    const next = { ...snapshot, ...patch };
    if (sameFriends(next.friends, snapshot.friends)) next.friends = snapshot.friends;
    if (next.status === snapshot.status && next.friends === snapshot.friends && next.pendingReceived === snapshot.pendingReceived) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function upsertFriend(friend: Friend) {
    // 排序的是新数组；lib 为 ES2022（各端运行时不一定有 toSorted），所以用 sort。
    // oxlint-disable-next-line unicorn/no-array-sort
    update({ friends: [...snapshot.friends.filter(item => item.id !== friend.id), friend].sort(compareFriends) });
  }

  function decrementPending() {
    update({ pendingReceived: Math.max(0, snapshot.pendingReceived - 1) });
  }

  async function doRefresh() {
    const started = generation;
    if (snapshot.status !== "ready") update({ status: "loading" });
    try {
      const [friends, pendingReceived] = await Promise.all([api.listFriends(), api.pendingCount()]);
      // oxlint-disable-next-line unicorn/no-array-sort
      if (started === generation) update({ status: "ready", friends: [...friends].sort(compareFriends), pendingReceived });
    } catch (error) {
      // 已加载过时保留旧数据，只把错误交给调用方。
      if (started === generation && snapshot.status !== "ready") update({ status: "error" });
      throw error;
    }
  }

  function refresh(): Promise<void> {
    if (!inflight) {
      const current = doRefresh().finally(() => {
        if (inflight === current) inflight = null;
      });
      inflight = current;
    }
    return inflight;
  }

  /** 409000 表示本地状态与服务端不一致（已是好友、已处理等）：先对齐，再抛给界面显示 msg。 */
  async function syncOnConflict<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCode.CONFLICT) await refresh().catch(() => {});
      throw error;
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getSnapshot: () => snapshot,

    refresh,

    send: (toUserId, message) =>
      syncOnConflict(async () => {
        const request = await api.sendRequest(toUserId, message);
        if (request.status === "accepted") {
          // 互相申请：对方发来的待处理申请随之通过。
          upsertFriend(asFriend(request.addressee, request.handledAt ?? request.createdAt));
          decrementPending();
        }
        return request;
      }),

    handle: (requestId, status) =>
      syncOnConflict(async () => {
        const request = await api.handleRequest(requestId, status);
        decrementPending();
        if (request.status === "accepted") upsertFriend(asFriend(request.requester, request.handledAt ?? request.createdAt));
        return request;
      }),

    remove: userId =>
      syncOnConflict(async () => {
        await api.removeFriend(userId);
        update({ friends: snapshot.friends.filter(friend => friend.id !== userId) });
      }),

    applyEvent(event) {
      switch (event.event) {
        case "friend.request.created":
          update({ pendingReceived: snapshot.pendingReceived + 1 });
          break;
        case "friend.request.accepted":
          upsertFriend(event.data.friend);
          break;
      }
    },

    clear() {
      generation++;
      inflight = null;
      update(IDLE);
    },
  };
}
