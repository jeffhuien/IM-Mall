import { ErrorCode } from "@im-mall/api-client";
import { ApiError } from "@im-mall/im-core";
import { friendStore } from "~/api/client";
import { describeError } from "./errors";

// 与 useAuth 相同：把 FriendStore 的快照桥接为响应式状态，模块级只订阅一次，所有组件共享。
const snapshot = shallowRef(friendStore.getSnapshot());
friendStore.subscribe(() => {
  snapshot.value = friendStore.getSnapshot();
});

export function useFriends() {
  return {
    status: computed(() => snapshot.value.status),
    friends: computed(() => snapshot.value.friends),
    pendingReceived: computed(() => snapshot.value.pendingReceived),
    refresh: friendStore.refresh,
    send: friendStore.send,
    handle: friendStore.handle,
    remove: friendStore.remove,
  };
}

/** 发送申请过于频繁时附上 retryAfter 换算的小时数，其余交给通用的 describeError。 */
export function describeFriendError(error: unknown): string {
  if (error instanceof ApiError && error.code === ErrorCode.TOO_MANY_REQUESTS) {
    const retryAfter = (error.data as { retryAfter?: number } | null)?.retryAfter;
    if (retryAfter) return error.message + "（约 " + Math.ceil(retryAfter / 3600) + " 小时后可以再次申请）";
  }
  return describeError(error);
}

/** 409000：本地状态与服务端不一致（已是好友、已处理等），调用方应重新加载当前列表。 */
export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === ErrorCode.CONFLICT;
}
