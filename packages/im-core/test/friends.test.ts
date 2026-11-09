import { ErrorCode } from "@im-mall/api-client";
import { describe, expect, it, vi } from "vitest";
import { ApiError, createAuthSession, createFriendsApi, createFriendStore, createHttpClient, type Friend, type FriendRequest, type FriendsApi } from "../src";
import { BASE, type FakeRequest, fakeFetch, memoryTokenStore, okResponse, REFRESH, tokenResponse } from "./helpers";

const ALICE = { id: "019a6b0e-0000-7000-8000-000000000001", username: "alice", displayName: "Alice" };
const BOB = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob" };
const CAROL = { id: "019a6b0e-0000-7000-8000-000000000003", username: "carol", displayName: "carol" };
const T = "2026-11-09T08:00:00.000000Z";

function friend(user: typeof ALICE, friendSince = T): Friend {
  return { ...user, friendSince };
}

function request(overrides: Partial<FriendRequest> = {}): FriendRequest {
  return { id: "req-1", requester: BOB, addressee: ALICE, message: "", status: "pending", createdAt: T, handledAt: null, ...overrides };
}

/** 真实的 HttpClient + 假 fetch：检查最终发出的路径、方法、查询参数与请求体。 */
function setupApi(data: unknown = null) {
  const { fetch, requests } = fakeFetch((req: FakeRequest) => (req.path === REFRESH ? tokenResponse(1) : okResponse(data)));
  const auth = createAuthSession({ baseUrl: BASE, tokenStore: memoryTokenStore("refresh-0"), fetch });
  const api = createFriendsApi(createHttpClient({ baseUrl: BASE, auth, fetch }));
  const last = () => {
    const { path, method, query, json } = requests.at(-1)!;
    return { path, method, query, json };
  };
  return { api, last };
}

describe("createFriendsApi", () => {
  it("searchUsers：GET /v1/users，未传的分页参数不带", async () => {
    const { api, last } = setupApi({ rows: [], page: 1, pageSize: 20, total: 0 });

    await api.searchUsers({ keyword: "ali" });
    expect(last()).toEqual({ path: "/api/v1/users", method: "GET", query: { keyword: "ali" }, json: null });
    await api.searchUsers({ keyword: "ali", page: 2, pageSize: 10 });
    expect(last().query).toEqual({ keyword: "ali", page: "2", pageSize: "10" });
  });

  it("listFriends 返回 rows；pendingCount 返回 count", async () => {
    const list = setupApi({ rows: [friend(BOB)] });
    await expect(list.api.listFriends()).resolves.toEqual([friend(BOB)]);
    expect(list.last()).toMatchObject({ path: "/api/v1/friends", method: "GET" });

    const count = setupApi({ count: 3 });
    await expect(count.api.pendingCount()).resolves.toBe(3);
    expect(count.last()).toMatchObject({ path: "/api/v1/friend-requests/pending-count", method: "GET" });
  });

  it("removeFriend：DELETE /v1/friends/{userId}", async () => {
    const { api, last } = setupApi();
    await expect(api.removeFriend(BOB.id)).resolves.toBeUndefined();
    expect(last()).toMatchObject({ path: "/api/v1/friends/" + BOB.id, method: "DELETE" });
  });

  it("listRequests：direction、cursor、limit 作为查询参数，cursor 为 null 时不带", async () => {
    const { api, last } = setupApi({ rows: [], nextCursor: null, hasMore: false });

    await api.listRequests({ direction: "received", cursor: null });
    expect(last()).toMatchObject({ path: "/api/v1/friend-requests", method: "GET", query: { direction: "received" } });
    await api.listRequests({ direction: "sent", cursor: "req-9", limit: 50 });
    expect(last().query).toEqual({ direction: "sent", cursor: "req-9", limit: "50" });
  });

  it("sendRequest 与 handleRequest 的请求体", async () => {
    const { api, last } = setupApi(request());

    await api.sendRequest(BOB.id, "hi");
    expect(last()).toEqual({ path: "/api/v1/friend-requests", method: "POST", query: {}, json: { toUserId: BOB.id, message: "hi" } });
    await api.handleRequest("req-1", "accepted");
    expect(last()).toEqual({ path: "/api/v1/friend-requests/req-1", method: "PATCH", query: {}, json: { status: "accepted" } });
  });
});

function fakeApi(overrides: Partial<FriendsApi> = {}): FriendsApi {
  return {
    searchUsers: vi.fn(),
    listFriends: vi.fn(async () => [friend(BOB), friend(ALICE)]),
    removeFriend: vi.fn(async () => {}),
    listRequests: vi.fn(),
    pendingCount: vi.fn(async () => 2),
    sendRequest: vi.fn(),
    handleRequest: vi.fn(),
    ...overrides,
  };
}

function conflict() {
  return new ApiError(409, ErrorCode.CONFLICT, "你们已经是好友");
}

async function readyStore(api: FriendsApi) {
  const store = createFriendStore(api);
  await store.refresh();
  return store;
}

describe("createFriendStore", () => {
  it("refresh：并发调用只请求一次，好友按昵称排序（不区分大小写）", async () => {
    const api = fakeApi({ listFriends: vi.fn(async () => [friend(CAROL), friend(BOB), friend(ALICE)]) });
    const store = createFriendStore(api);
    const listener = vi.fn();
    store.subscribe(listener);

    const pending = Promise.all([store.refresh(), store.refresh()]);
    expect(store.getSnapshot().status).toBe("loading");
    await pending;

    expect(api.listFriends).toHaveBeenCalledOnce();
    expect(api.pendingCount).toHaveBeenCalledOnce();
    expect(store.getSnapshot()).toEqual({ status: "ready", friends: [friend(ALICE), friend(BOB), friend(CAROL)], pendingReceived: 2 });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("数据不变时快照引用不变，不通知订阅者", async () => {
    const store = await readyStore(fakeApi());
    const before = store.getSnapshot();
    const listener = vi.fn();
    store.subscribe(listener);

    await store.refresh();

    expect(store.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("首次加载失败 → error；已加载过时失败保留旧数据", async () => {
    let fail = true;
    const api = fakeApi({
      pendingCount: vi.fn(async () => {
        if (fail) throw new Error("offline");
        return 1;
      }),
    });
    const store = createFriendStore(api);
    await expect(store.refresh()).rejects.toThrow("offline");
    expect(store.getSnapshot().status).toBe("error");

    fail = false;
    await store.refresh();
    fail = true;
    await expect(store.refresh()).rejects.toThrow("offline");
    expect(store.getSnapshot()).toMatchObject({ status: "ready", pendingReceived: 1 });
  });

  it("handle(accepted)：申请人加入列表，待处理数减 1", async () => {
    const accepted = request({ requester: CAROL, status: "accepted", handledAt: "2026-11-09T09:00:00.000000Z" });
    const store = await readyStore(fakeApi({ handleRequest: vi.fn(async () => accepted) }));

    await expect(store.handle("req-1", "accepted")).resolves.toBe(accepted);

    expect(store.getSnapshot().friends).toEqual([friend(ALICE), friend(BOB), friend(CAROL, accepted.handledAt!)]);
    expect(store.getSnapshot().pendingReceived).toBe(1);
  });

  it("handle(rejected)：只减待处理数", async () => {
    const store = await readyStore(fakeApi({ handleRequest: vi.fn(async () => request({ status: "rejected", handledAt: T })) }));
    const friends = store.getSnapshot().friends;

    await store.handle("req-1", "rejected");

    expect(store.getSnapshot().friends).toBe(friends);
    expect(store.getSnapshot().pendingReceived).toBe(1);
  });

  it("send：pending 不改列表；accepted（互相申请）加入对方并减待处理数", async () => {
    const sendRequest = vi.fn(async () => request({ requester: ALICE, addressee: BOB }));
    const store = await readyStore(fakeApi({ listFriends: vi.fn(async () => []), sendRequest }));

    await store.send(BOB.id, "hi");
    expect(sendRequest).toHaveBeenCalledWith(BOB.id, "hi");
    expect(store.getSnapshot()).toMatchObject({ friends: [], pendingReceived: 2 });

    sendRequest.mockResolvedValueOnce(request({ requester: ALICE, addressee: CAROL, status: "accepted", handledAt: T }));
    await store.send(CAROL.id, "");
    expect(store.getSnapshot()).toMatchObject({ friends: [friend(CAROL)], pendingReceived: 1 });
  });

  it("remove：从列表移出", async () => {
    const api = fakeApi();
    const store = await readyStore(api);

    await store.remove(BOB.id);

    expect(api.removeFriend).toHaveBeenCalledWith(BOB.id);
    expect(store.getSnapshot().friends).toEqual([friend(ALICE)]);
  });

  it("409000 时先 refresh 再抛错；其他错误不 refresh", async () => {
    const api = fakeApi({
      sendRequest: vi
        .fn()
        .mockRejectedValueOnce(conflict())
        .mockRejectedValueOnce(new ApiError(404, ErrorCode.NOT_FOUND, "用户不存在")),
    });
    const store = await readyStore(api);

    const error = await store.send(BOB.id, "").catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: ErrorCode.CONFLICT });
    expect(api.listFriends).toHaveBeenCalledTimes(2);

    await expect(store.send(BOB.id, "")).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    expect(api.listFriends).toHaveBeenCalledTimes(2);
  });

  it("applyEvent：created 使待处理数加 1；accepted 把新好友加入列表", async () => {
    const store = await readyStore(fakeApi());

    store.applyEvent({ event: "friend.request.created", data: request() });
    expect(store.getSnapshot().pendingReceived).toBe(3);

    store.applyEvent({ event: "friend.request.accepted", data: { request: request({ status: "accepted", handledAt: T }), friend: friend(CAROL) } });
    expect(store.getSnapshot().friends.map(item => item.username)).toEqual(["alice", "bob", "carol"]);
    // 重复的事件不会重复加入。
    const snapshot = store.getSnapshot();
    store.applyEvent({ event: "friend.request.accepted", data: { request: request({ status: "accepted", handledAt: T }), friend: friend(CAROL) } });
    expect(store.getSnapshot()).toBe(snapshot);
  });

  it("clear：回到 idle，丢弃进行中的刷新结果", async () => {
    let resolve!: (friends: Friend[]) => void;
    const api = fakeApi({ listFriends: vi.fn(() => new Promise<Friend[]>(done => (resolve = done))) });
    const store = createFriendStore(api);

    const pending = store.refresh();
    store.clear();
    resolve([friend(BOB)]);
    await pending;

    expect(store.getSnapshot()).toEqual({ status: "idle", friends: [], pendingReceived: 0 });
  });
});
