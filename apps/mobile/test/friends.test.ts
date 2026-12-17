import type { ConversationSummary, Friend } from "@im-mall/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  listFriends: vi.fn(),
  pendingRequestCount: vi.fn(),
  removeFriend: vi.fn(),
  sendFriendRequest: vi.fn(),
  handleFriendRequest: vi.fn(),
}));

import * as api from "@im-mall/api-client";
import { resetAllStores } from "../src/platform";
import { useConversationsStore } from "../src/stores/conversations";
import { useFriendsStore } from "../src/stores/friends";

const friend = (id: string, displayName: string, extra: Partial<Friend> = {}): Friend => ({
  id,
  username: id,
  displayName,
  avatarUrl: null,
  isBot: false,
  friendSince: "2026-01-01T00:00:00Z",
  online: false,
  ...extra,
});
const direct = (id: string, peerId: string): ConversationSummary =>
  ({
    id,
    type: "direct",
    title: null,
    peer: { id: peerId, username: peerId, displayName: peerId, avatarUrl: null, isBot: false },
    canSend: true,
    unreadCount: 0,
    lastMessageAt: null,
    createdAt: "2026-01-01T00:00:00Z",
  }) as ConversationSummary;

const store = () => useFriendsStore.getState();
const names = () => store().friends.map(item => item.displayName);

beforeEach(() => {
  resetAllStores();
  vi.mocked(api.listFriends).mockReset();
  vi.mocked(api.pendingRequestCount).mockReset().mockResolvedValue(0);
  vi.mocked(api.removeFriend).mockReset();
  vi.mocked(api.sendFriendRequest).mockReset();
  vi.mocked(api.handleFriendRequest).mockReset();
});

describe("refresh", () => {
  it("加载好友和待处理数：状态 loading → ready，按展示名排序（不区分大小写）", async () => {
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "bob"), friend("2", "Alice"), friend("3", "carol")]);
    vi.mocked(api.pendingRequestCount).mockResolvedValue(2);
    const loading = store().refresh();
    expect(store().status).toBe("loading");
    await loading;
    expect(store().status).toBe("ready");
    expect(names()).toEqual(["Alice", "bob", "carol"]);
    expect(store().pendingReceived).toBe(2);
  });

  it("并发调用共用一次请求", async () => {
    vi.mocked(api.listFriends).mockResolvedValue([]);
    await Promise.all([store().refresh(), store().refresh()]);
    expect(api.listFriends).toHaveBeenCalledTimes(1);
  });

  it("首次加载失败：状态 error 并抛错；已加载后刷新失败：保留旧数据", async () => {
    vi.mocked(api.listFriends).mockRejectedValueOnce(new Error("断网"));
    await expect(store().refresh()).rejects.toThrow("断网");
    expect(store().status).toBe("error");

    vi.mocked(api.listFriends).mockResolvedValueOnce([friend("1", "Alice")]);
    await store().refresh();
    vi.mocked(api.listFriends).mockRejectedValueOnce(new Error("断网"));
    await expect(store().refresh()).rejects.toThrow();
    expect(store().status).toBe("ready");
    expect(names()).toEqual(["Alice"]);
  });

  it("退出登录时重置；退出前还在途中的请求返回后丢弃", async () => {
    let resolve!: (list: Friend[]) => void;
    vi.mocked(api.listFriends).mockReturnValue(new Promise(r => (resolve = r)));
    const loading = store().refresh();
    resetAllStores();
    resolve([friend("1", "Alice")]);
    await loading;
    expect(store().friends).toEqual([]);
    expect(store().status).toBe("idle");
  });
});

const canSend = (id: string) => useConversationsStore.getState().conversations.find(item => item.id === id)?.canSend;

describe("remove", () => {
  beforeEach(async () => {
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice"), friend("2", "Bob")]);
    await store().refresh();
  });

  it("成功：从列表移除，与他的私聊改为不能发送，其他私聊不受影响", async () => {
    useConversationsStore.setState({ conversations: [direct("d1", "1"), direct("d2", "2")] });
    vi.mocked(api.removeFriend).mockResolvedValue(undefined as never);
    await store().remove("1");
    expect(api.removeFriend).toHaveBeenCalledWith("1");
    expect(names()).toEqual(["Bob"]);
    expect(canSend("d1")).toBe(false);
    expect(canSend("d2")).toBe(true);
  });

  it("409000：先刷新列表，再把错误抛出", async () => {
    vi.mocked(api.removeFriend).mockRejectedValue(new api.ApiError(409, api.ErrorCode.CONFLICT, "状态已变化", null, "req"));
    vi.mocked(api.listFriends).mockResolvedValue([friend("2", "Bob")]);
    await expect(store().remove("1")).rejects.toMatchObject({ code: api.ErrorCode.CONFLICT });
    expect(names()).toEqual(["Bob"]);
  });

  it("其他错误：列表不变，不刷新", async () => {
    vi.mocked(api.removeFriend).mockRejectedValue(new Error("断网"));
    await expect(store().remove("1")).rejects.toThrow("断网");
    expect(names()).toEqual(["Alice", "Bob"]);
    expect(api.listFriends).toHaveBeenCalledTimes(1);
  });
});

describe("实时事件", () => {
  beforeEach(async () => {
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice"), friend("2", "Bob")]);
    await store().refresh();
  });

  it("presence.changed：只改这位好友的在线状态", () => {
    store().presenceChanged("1", true);
    expect(store().friends.map(item => item.online)).toEqual([true, false]);
    store().presenceChanged("1", false);
    expect(store().friends.map(item => item.online)).toEqual([false, false]);
    store().presenceChanged("not-a-friend", true);
    expect(names()).toEqual(["Alice", "Bob"]);
  });

  it("friend.request.created：待处理数加 1", () => {
    store().requestReceived();
    store().requestReceived();
    expect(store().pendingReceived).toBe(2);
  });

  it("friend.request.accepted：新好友按排序加入，重复事件不产生重复项", () => {
    store().requestAccepted(friend("3", "Aaron"));
    store().requestAccepted(friend("3", "Aaron"));
    expect(names()).toEqual(["Aaron", "Alice", "Bob"]);
  });
});

describe("删好友后重新加回", () => {
  beforeEach(async () => {
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice"), friend("2", "Bob")]);
    await store().refresh();
    useConversationsStore.setState({ conversations: [direct("d1", "1"), direct("d2", "2")] });
  });

  it("自己删的：对方同意后（friend.request.accepted）私聊可以发送", async () => {
    vi.mocked(api.removeFriend).mockResolvedValue(undefined as never);
    await store().remove("2");
    expect(canSend("d2")).toBe(false);
    store().requestAccepted(friend("2", "Bob"));
    expect(canSend("d2")).toBe(true);
  });

  it("被对方删的（发送失败后锁住）：对方同意后只解开和他的私聊", () => {
    useConversationsStore.getState().setCanSend("d1", false);
    useConversationsStore.getState().setCanSend("d2", false);
    store().requestAccepted(friend("2", "Bob"));
    expect(canSend("d2")).toBe(true);
    expect(canSend("d1")).toBe(false);
  });
});

const brief = (id: string, displayName: string) => ({ id, username: id, displayName, avatarUrl: null, isBot: false });
const request = (status: api.FriendRequest["status"], extra: Partial<api.FriendRequest> = {}): api.FriendRequest => ({
  id: "r1",
  requester: brief("me", "我"),
  addressee: brief("2", "Bob"),
  message: "你好",
  status,
  createdAt: "2026-02-01T00:00:00Z",
  handledAt: null,
  ...extra,
});
const conflict = () => new api.ApiError(409, api.ErrorCode.CONFLICT, "你们已经是好友", null, "req");

describe("send", () => {
  beforeEach(async () => {
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice")]);
    vi.mocked(api.pendingRequestCount).mockResolvedValue(1);
    await store().refresh();
  });

  it("成功（待处理）：用对方 id 和附言调用接口，好友列表和待处理数不变", async () => {
    vi.mocked(api.sendFriendRequest).mockResolvedValue(request("pending"));
    const result = await store().send("2", "你好");
    expect(api.sendFriendRequest).toHaveBeenCalledWith("2", "你好");
    expect(result.status).toBe("pending");
    expect(names()).toEqual(["Alice"]);
    expect(store().pendingReceived).toBe(1);
    expect(api.listFriends).toHaveBeenCalledTimes(1);
  });

  it("对方也申请过（返回 accepted）：直接成为好友，待处理数减 1，并重新拉取好友列表取回在线状态", async () => {
    vi.mocked(api.sendFriendRequest).mockResolvedValue(request("accepted", { handledAt: "2026-02-01T00:00:01Z" }));
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice"), friend("2", "Bob", { online: true })]);
    vi.mocked(api.pendingRequestCount).mockResolvedValue(0);
    await store().send("2", "你好");
    expect(names()).toEqual(["Alice", "Bob"]);
    expect(store().pendingReceived).toBe(0);
    await vi.waitFor(() => expect(store().friends.find(item => item.id === "2")?.online).toBe(true));
  });

  it("409000：先刷新好友列表，再把错误抛出", async () => {
    vi.mocked(api.sendFriendRequest).mockRejectedValue(conflict());
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice"), friend("2", "Bob")]);
    await expect(store().send("2", "")).rejects.toMatchObject({ code: api.ErrorCode.CONFLICT });
    expect(names()).toEqual(["Alice", "Bob"]);
  });

  it("其他错误（如 429000）：抛出，不刷新", async () => {
    vi.mocked(api.sendFriendRequest).mockRejectedValue(new api.ApiError(429, api.ErrorCode.TOO_MANY_REQUESTS, "太多", { retryAfter: 60 }, "req"));
    await expect(store().send("2", "")).rejects.toMatchObject({ code: api.ErrorCode.TOO_MANY_REQUESTS });
    expect(api.listFriends).toHaveBeenCalledTimes(1);
  });
});

describe("handle", () => {
  beforeEach(async () => {
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice")]);
    vi.mocked(api.pendingRequestCount).mockResolvedValue(2);
    await store().refresh();
  });

  it("同意：用申请 id 和 accepted 调用接口，申请人加入好友列表，待处理数减 1", async () => {
    vi.mocked(api.handleFriendRequest).mockResolvedValue(request("accepted", { requester: brief("3", "Carol"), addressee: brief("me", "我"), handledAt: "2026-02-01T00:00:01Z" }));
    vi.mocked(api.listFriends).mockResolvedValue([friend("1", "Alice"), friend("3", "Carol", { online: true })]);
    vi.mocked(api.pendingRequestCount).mockResolvedValue(1);
    await store().handle("r1", "accepted");
    expect(api.handleFriendRequest).toHaveBeenCalledWith("r1", "accepted");
    expect(names()).toEqual(["Alice", "Carol"]);
    expect(store().pendingReceived).toBe(1);
    await vi.waitFor(() => expect(store().friends.find(item => item.id === "3")?.online).toBe(true)); // 重新拉取，取回在线状态
  });

  it("拒绝：好友列表不变，待处理数减 1，且不会减到负数", async () => {
    vi.mocked(api.handleFriendRequest).mockResolvedValue(request("rejected", { requester: brief("3", "Carol") }));
    await store().handle("r1", "rejected");
    await store().handle("r2", "rejected");
    await store().handle("r3", "rejected");
    expect(api.handleFriendRequest).toHaveBeenLastCalledWith("r3", "rejected");
    expect(names()).toEqual(["Alice"]);
    expect(store().pendingReceived).toBe(0);
  });

  it("409000（已处理）：先刷新，再把错误抛出，待处理数以服务端为准", async () => {
    vi.mocked(api.handleFriendRequest).mockRejectedValue(new api.ApiError(409, api.ErrorCode.CONFLICT, "该申请已处理", null, "req"));
    vi.mocked(api.pendingRequestCount).mockResolvedValue(1);
    await expect(store().handle("r1", "accepted")).rejects.toMatchObject({ code: api.ErrorCode.CONFLICT });
    expect(store().pendingReceived).toBe(1);
    expect(api.listFriends).toHaveBeenCalledTimes(2);
  });
});
