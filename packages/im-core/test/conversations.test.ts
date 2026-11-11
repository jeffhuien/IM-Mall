import { ErrorCode } from "@im-mall/api-client";
import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  createAuthSession,
  createConversationsApi,
  createConversationStore,
  createHttpClient,
  createMessageStore,
  type ConversationDetail,
  type ConversationsApi,
  type ConversationSummary,
  type Message,
  type MessagePage,
  NetworkError,
} from "../src";
import { BASE, fakeFetch, memoryTokenStore, okResponse, REFRESH, tokenResponse } from "./helpers";

const ALICE = { id: "019a6b0e-0000-7000-8000-000000000001", username: "alice", displayName: "Alice" };
const BOB = { id: "019a6b0e-0000-7000-8000-000000000002", username: "bob", displayName: "Bob" };
const T = (minute: number) => `2026-11-10T08:${String(minute).padStart(2, "0")}:00.000000Z`;

function summary(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return { id: "c1", type: "group", title: "群", peer: null, memberCount: 3, lastSeq: 0, lastMessage: null, lastMessageAt: null, createdAt: T(0), canSend: true, ...overrides };
}

function message(seq: number, overrides: Partial<Message> = {}): Message {
  return { id: "m" + seq, conversationId: "c1", seq, sender: BOB, clientMessageId: "cm" + seq, content: "msg " + seq, createdAt: T(seq), ...overrides };
}

const page = (rows: Message[], hasMore = false): MessagePage => ({ rows, hasMore, nextCursor: hasMore ? String(rows[0]?.seq) : null });

// ---- API ----

describe("createConversationsApi", () => {
  function setupApi(data: unknown = null) {
    const { fetch, requests } = fakeFetch(req => (req.path === REFRESH ? tokenResponse(1) : okResponse(data)));
    const auth = createAuthSession({ baseUrl: BASE, tokenStore: memoryTokenStore("refresh-0"), fetch });
    const api = createConversationsApi(createHttpClient({ baseUrl: BASE, auth, fetch }));
    const last = () => {
      const { path, method, query, json } = requests.at(-1)!;
      return { path, method, query, json };
    };
    return { api, last };
  }

  it("listConversations 返回 rows", async () => {
    const { api, last } = setupApi({ rows: [summary()] });
    await expect(api.listConversations()).resolves.toEqual([summary()]);
    expect(last()).toMatchObject({ path: "/api/v1/conversations", method: "GET" });
  });

  it("创建会话按 type 生成不同的请求体", async () => {
    const { api, last } = setupApi({});

    await api.createDirect(BOB.id);
    expect(last()).toMatchObject({ path: "/api/v1/conversations", method: "POST", json: { type: "direct", userId: BOB.id } });
    await api.createGroup("周末爬山", [BOB.id]);
    expect(last().json).toEqual({ type: "group", title: "周末爬山", memberIds: [BOB.id] });
  });

  it("getConversation 与 listMessages：路径与查询参数，未传的参数不带", async () => {
    const { api, last } = setupApi({});

    await api.getConversation("c1");
    expect(last()).toMatchObject({ path: "/api/v1/conversations/c1", method: "GET" });
    await api.listMessages("c1");
    expect(last()).toMatchObject({ path: "/api/v1/conversations/c1/messages", query: {} });
    await api.listMessages("c1", { before: 11, limit: 50 });
    expect(last().query).toEqual({ before: "11", limit: "50" });
    await api.listMessages("c1", { after: 0 });
    expect(last().query).toEqual({ after: "0" });
  });
});

// ---- 会话列表 ----

describe("createConversationStore", () => {
  function setup(rows: ConversationSummary[] = []) {
    const api = {
      listConversations: vi.fn(async () => rows),
      createDirect: vi.fn(),
      createGroup: vi.fn(),
    } as unknown as ConversationsApi;
    return { api, store: createConversationStore(api) };
  }

  it("refresh 按最近消息时间倒序，没有消息的按创建时间；并发调用共享一次请求", async () => {
    const { api, store } = setup([summary({ id: "a", createdAt: T(1) }), summary({ id: "b", createdAt: T(0), lastMessageAt: T(9), lastSeq: 1 }), summary({ id: "c", createdAt: T(5) })]);

    await Promise.all([store.refresh(), store.refresh()]);

    expect(api.listConversations).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().status).toBe("ready");
    expect(store.getSnapshot().conversations.map(item => item.id)).toEqual(["b", "c", "a"]);
  });

  it("applyMessage 更新摘要并移到最前，旧 seq 不覆盖新摘要", async () => {
    const { store } = setup([summary({ id: "c1", lastSeq: 2, lastMessageAt: T(2) }), summary({ id: "c2", lastSeq: 1, lastMessageAt: T(3) })]);
    await store.refresh();

    store.applyMessage(message(3, { content: "第一行\n" + "长".repeat(80), createdAt: T(8) }));

    const [first, second] = store.getSnapshot().conversations;
    expect(first).toMatchObject({ id: "c1", lastSeq: 3, lastMessageAt: T(8) });
    expect(first!.lastMessage).toMatchObject({ seq: 3, senderName: "Bob", content: "第一行 " + "长".repeat(56) });
    expect(second!.id).toBe("c2");

    const before = store.getSnapshot();
    store.applyMessage(message(2));
    expect(store.getSnapshot()).toBe(before);
  });

  it("未知会话触发 refresh", async () => {
    const { api, store } = setup([summary({ id: "c1" })]);
    await store.refresh();

    store.applyMessage(message(1, { conversationId: "unknown" }));

    expect(api.listConversations).toHaveBeenCalledTimes(2);
  });

  it("openDirect：没有消息的私聊不加入列表，有消息时合并且不重复", async () => {
    const { api, store } = setup();
    const empty = { ...summary({ id: "d1", type: "direct" }), creatorId: ALICE.id, members: [] } as ConversationDetail;
    vi.mocked(api.createDirect).mockResolvedValueOnce(empty);
    await store.openDirect(BOB.id);
    expect(store.getSnapshot().conversations).toEqual([]);

    const withMessage = { ...empty, lastSeq: 2, lastMessageAt: T(2) };
    vi.mocked(api.createDirect).mockResolvedValue(withMessage);
    await store.openDirect(BOB.id);
    await store.openDirect(BOB.id);
    expect(store.getSnapshot().conversations).toHaveLength(1);
    expect(store.getSnapshot().conversations[0]).not.toHaveProperty("members");
  });

  it("applyEvent、setCanSend；clear 后丢弃进行中的请求结果；快照不变时引用不变", async () => {
    const { api, store } = setup();
    store.applyEvent({ event: "conversation.created", data: summary({ id: "g1" }) });
    expect(store.getSnapshot().conversations.map(item => item.id)).toEqual(["g1"]);
    store.setCanSend("g1", false);
    expect(store.getSnapshot().conversations[0]!.canSend).toBe(false);
    const same = store.getSnapshot();
    store.setCanSend("g1", false);
    expect(store.getSnapshot()).toBe(same);

    let resolve!: (rows: ConversationSummary[]) => void;
    vi.mocked(api.listConversations).mockReturnValue(new Promise(r => (resolve = r)));
    const refreshing = store.refresh();
    store.clear();
    resolve([summary({ id: "late" })]);
    await refreshing;
    expect(store.getSnapshot().conversations).toEqual([]);
  });
});

// ---- 消息 ----

describe("createMessageStore", () => {
  function setup(first: MessagePage = page([])) {
    const api = { listMessages: vi.fn(async () => first) } as unknown as ConversationsApi & { listMessages: ReturnType<typeof vi.fn> };
    const send = vi.fn(async (body: { conversationId: string; clientMessageId: string; content: string }) => message(1, { clientMessageId: body.clientMessageId, content: body.content }));
    const onSent = vi.fn();
    const onForbidden = vi.fn();
    let n = 0;
    const store = createMessageStore(api, { send, onSent, onForbidden, createId: () => "id-" + ++n });
    return { api, send, onSent, onForbidden, store };
  }
  const seqs = (store: ReturnType<typeof setup>["store"]) => store.getSnapshot("c1").messages.map(item => item.seq);
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it("open 加载最新一页；loadOlder 拼接在前且不重复", async () => {
    const { api, store } = setup(page([message(3), message(4)], true));
    await store.open("c1");
    expect(seqs(store)).toEqual([3, 4]);
    expect(store.getSnapshot("c1")).toMatchObject({ status: "ready", hasMoreBefore: true });

    api.listMessages.mockResolvedValue(page([message(2), message(3)], false));
    await store.loadOlder("c1");

    expect(api.listMessages).toHaveBeenLastCalledWith("c1", { before: 3, limit: 50 });
    expect(seqs(store)).toEqual([2, 3, 4]);
    expect(store.getSnapshot("c1").hasMoreBefore).toBe(false);
  });

  it("重复的 seq 忽略；seq 连续的实时消息直接追加", async () => {
    const { store } = setup(page([message(1)]));
    await store.open("c1");

    store.applyMessage(message(1));
    store.applyMessage(message(2));

    expect(seqs(store)).toEqual([1, 2]);
  });

  it("seq 跳跃时先暂存，catchUp 补齐后按顺序合并", async () => {
    const { api, store } = setup(page([message(1)]));
    await store.open("c1");
    api.listMessages.mockResolvedValue(page([message(2), message(3)]));

    store.applyMessage(message(4));
    expect(seqs(store)).toEqual([1]);
    await flush();

    expect(api.listMessages).toHaveBeenLastCalledWith("c1", { after: 1, limit: 100 });
    expect(seqs(store)).toEqual([1, 2, 3, 4]);
  });

  it("加载中收到的消息在加载完成后合并；未打开的会话不保存实时消息", async () => {
    const { api, store } = setup();
    store.applyMessage(message(1));
    expect(store.getSnapshot("c1").messages).toEqual([]);

    let resolve!: (value: MessagePage) => void;
    api.listMessages.mockReturnValue(new Promise(r => (resolve = r)));
    const opening = store.open("c1");
    store.applyMessage(message(3));
    resolve(page([message(1), message(2)]));
    await opening;

    expect(seqs(store)).toEqual([1, 2, 3]);
  });

  it("catchUp 超过 5 页时改为重新加载最新一页", async () => {
    const { api, store } = setup(page([message(1)]));
    await store.open("c1");
    let seq = 1;
    api.listMessages.mockImplementation(async (_id: string, params?: { after?: number }) => {
      if (params?.after === undefined) return page([message(900), message(901)], true);
      return page([message(++seq)], true);
    });

    await store.catchUp("c1");

    expect(api.listMessages).toHaveBeenCalledTimes(1 + 5 + 1);
    expect(seqs(store)).toEqual([900, 901]);
    expect(store.getSnapshot("c1").hasMoreBefore).toBe(true);
  });

  it("发送：先出现 pending，ack 成功后移出并更新会话摘要", async () => {
    const { send, onSent, store } = setup(page([]));
    await store.open("c1");

    store.send("c1", "你好");
    expect(store.getSnapshot("c1").pending).toMatchObject([{ clientMessageId: "id-1", content: "你好", state: "sending" }]);
    await flush();

    expect(send).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: "id-1", content: "你好" });
    expect(store.getSnapshot("c1").pending).toEqual([]);
    expect(seqs(store)).toEqual([1]);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("发送失败：NetworkError 标为 failed 可重试，重试用同一个 clientMessageId", async () => {
    const { send, store } = setup(page([]));
    await store.open("c1");
    send.mockRejectedValueOnce(new NetworkError());

    store.send("c1", "hi");
    await flush();
    expect(store.getSnapshot("c1").pending).toMatchObject([{ state: "failed", error: "网络异常，消息未发送成功" }]);

    store.retry("c1", "id-1");
    expect(store.getSnapshot("c1").pending[0]).toMatchObject({ state: "sending", error: null });
    await flush();

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0].clientMessageId).toBe("id-1");
    expect(store.getSnapshot("c1").pending).toEqual([]);
  });

  it("403000 标为 failed 并通知不能再发送；429000 显示服务端 msg；discard 删除失败的消息", async () => {
    const { send, onForbidden, store } = setup(page([]));
    await store.open("c1");
    send.mockRejectedValueOnce(new ApiError(403, ErrorCode.FORBIDDEN, "你们已不是好友，不能发送消息"));
    send.mockRejectedValueOnce(new ApiError(429, ErrorCode.TOO_MANY_REQUESTS, "发送太频繁，请稍后再试"));

    store.send("c1", "a");
    store.send("c1", "b");
    await flush();

    expect(onForbidden).toHaveBeenCalledWith("c1");
    expect(store.getSnapshot("c1").pending.map(item => item.error)).toEqual(["你们已不是好友，不能发送消息", "发送太频繁，请稍后再试"]);
    store.discard("c1", "id-1");
    expect(store.getSnapshot("c1").pending.map(item => item.clientMessageId)).toEqual(["id-2"]);
  });

  it("连续发送按顺序串行执行，前一条失败不阻塞后面的", async () => {
    const { send, store } = setup(page([]));
    await store.open("c1");
    const order: string[] = [];
    let release!: () => void;
    send.mockImplementationOnce(async body => {
      order.push("start " + body.content);
      await new Promise<void>(r => (release = r));
      throw new NetworkError();
    });
    let nextSeq = 0;
    send.mockImplementation(async body => {
      order.push("start " + body.content);
      return message(++nextSeq, { clientMessageId: body.clientMessageId });
    });

    store.send("c1", "1");
    store.send("c1", "2");
    store.send("c1", "3");
    await flush();
    expect(order).toEqual(["start 1"]);
    release();
    await flush();

    expect(order).toEqual(["start 1", "start 2", "start 3"]);
    expect(store.getSnapshot("c1").pending.map(item => item.state)).toEqual(["failed"]);
  });

  it("ack 超时后消息其实已写入：catchUp 拉到同一 clientMessageId 时 pending 被移除", async () => {
    const { api, send, store } = setup(page([]));
    await store.open("c1");
    send.mockRejectedValueOnce(new NetworkError());
    store.send("c1", "hi");
    await flush();
    expect(store.getSnapshot("c1").pending[0]!.state).toBe("failed");

    api.listMessages.mockResolvedValue(page([message(1, { clientMessageId: "id-1" })]));
    await store.catchUp("c1");

    expect(store.getSnapshot("c1").pending).toEqual([]);
    expect(seqs(store)).toEqual([1]);
  });

  it("ack 的 seq 与本地有缺口时，pending 保留到补齐、正式消息进入 messages 为止", async () => {
    const { api, send, store } = setup(page([message(1)]));
    await store.open("c1");
    send.mockResolvedValueOnce(message(3, { clientMessageId: "id-1" }));
    let resolve!: (value: MessagePage) => void;
    api.listMessages.mockReturnValue(new Promise(r => (resolve = r)));

    store.send("c1", "hi");
    await flush();
    expect(store.getSnapshot("c1").pending).toHaveLength(1);
    expect(seqs(store)).toEqual([1]);

    resolve(page([message(2)]));
    await flush();

    expect(seqs(store)).toEqual([1, 2, 3]);
    expect(store.getSnapshot("c1").pending).toEqual([]);
  });

  it("其他标签页发出的消息通过广播到达，没有对应的 pending 也直接显示", async () => {
    const { store } = setup(page([message(1)]));
    await store.open("c1");

    store.applyMessage(message(2, { sender: ALICE, clientMessageId: "from-other-tab" }));

    expect(seqs(store)).toEqual([1, 2]);
  });

  it("catchUpAll 只补已加载的会话；clear 后到达的结果被丢弃，快照回到初始", async () => {
    const { api, store } = setup(page([message(1)]));
    await store.open("c1");
    store.send("c2", "没打开过的会话");
    api.listMessages.mockClear();

    await store.catchUpAll();
    expect(api.listMessages).toHaveBeenCalledTimes(1);

    let resolve!: (value: MessagePage) => void;
    api.listMessages.mockReturnValue(new Promise(r => (resolve = r)));
    const catching = store.catchUp("c1");
    store.clear();
    resolve(page([message(2)]));
    await catching;

    expect(store.getSnapshot("c1")).toMatchObject({ status: "idle", messages: [], pending: [] });
  });

  it("订阅按会话通知；状态不变时 getSnapshot 返回同一引用", async () => {
    const { store } = setup(page([message(1)]));
    const listener = vi.fn();
    const other = vi.fn();
    store.subscribe("c1", listener);
    store.subscribe("c2", other);

    await store.open("c1");
    const snapshot = store.getSnapshot("c1");

    expect(listener).toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(store.getSnapshot("c1")).toBe(snapshot);
  });
});
