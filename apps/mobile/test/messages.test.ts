// 对应 apps/web/test/messages-store.test.ts（文字消息部分）：补齐规则、逐条发送、失败重试、已读相关。
import { ApiError, ErrorCode, type ConversationSummary, type Message, type MessagePage } from "@im-mall/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

// expo-secure-store 是原生模块，store 经 platform 间接引用它，测试里换成空实现。
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
vi.mock("socket.io-client", () => ({ io: vi.fn() }));
vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  listMessages: vi.fn(),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  recallMessage: vi.fn(),
  markRead: vi.fn(),
  createUpload: vi.fn(),
  uploadToStorage: vi.fn(),
}));

import * as api from "@im-mall/api-client";
import { resetAllStores } from "../src/platform";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { selectConversationMessages, useMessagesStore } from "../src/stores/messages";
import { useSocketStore } from "../src/stores/socket";

const BOB = { id: "u-bob", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };
const listMessages = vi.mocked(api.listMessages);
const store = () => useMessagesStore.getState();
const stateOf = (id = "c1") => selectConversationMessages(id)(store());
const seqs = (id = "c1") => stateOf(id).messages.map(m => m.seq);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function message(seq: number, clientMessageId = `cm${seq}`, conversationId = "c1"): Message {
  return {
    id: `m${seq}`,
    conversationId,
    seq,
    sender: BOB,
    clientMessageId,
    type: "text",
    content: `消息 ${seq}`,
    file: null,
    createdAt: new Date(2026, 0, 1, 0, seq).toISOString(),
    recall: null,
    mentions: [],
  } as Message;
}
const page = (list: number[], hasMore = false): MessagePage => ({ rows: list.map(seq => message(seq)), hasMore, nextCursor: null });

const summary = (extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "c1",
  type: "direct",
  title: null,
  peer: BOB,
  memberCount: 2,
  lastSeq: 2,
  lastMessage: null,
  lastMessageAt: null,
  createdAt: "2026-01-01T00:00:00.000000Z",
  canSend: true,
  unreadCount: 0,
  myRole: "member",
  mentionedMe: false,
  ...extra,
});

/** 打开会话 c1：最新一页是 1、2，随后的补齐没有新消息。 */
async function openWith12() {
  listMessages.mockResolvedValueOnce(page([1, 2])).mockResolvedValueOnce(page([]));
  await store().open("c1");
  listMessages.mockClear();
}

beforeEach(() => {
  resetAllStores();
  listMessages.mockReset();
  vi.mocked(api.markRead)
    .mockReset()
    .mockResolvedValue(undefined as never);
  useAuthStore.setState({ status: "authenticated", user: { id: "me", displayName: "我" } as never });
});

describe("打开会话与翻页", () => {
  it("先加载最新一页，再补齐一次；状态 loading → ready", async () => {
    listMessages.mockResolvedValueOnce(page([1, 2], true)).mockResolvedValueOnce(page([]));
    const opening = store().open("c1");
    expect(stateOf().status).toBe("loading");
    await opening;

    expect(listMessages.mock.calls).toEqual([
      ["c1", { limit: 50 }],
      ["c1", { after: 2, limit: 100 }],
    ]);
    expect(stateOf()).toMatchObject({ status: "ready", hasMoreBefore: true });
    expect(seqs()).toEqual([1, 2]);
  });

  it("加载失败：状态为 error 并抛错；再次打开可以重新加载", async () => {
    listMessages.mockRejectedValueOnce(new Error("断网"));
    await expect(store().open("c1")).rejects.toThrow("断网");
    expect(stateOf().status).toBe("error");

    await openWith12();
    expect(stateOf().status).toBe("ready");
  });

  it("向上翻页：一页页加载更早的消息，直到最早一条，没有重复或缺失", async () => {
    listMessages.mockResolvedValueOnce(page([5, 6], true)).mockResolvedValueOnce(page([]));
    await store().open("c1");
    listMessages.mockResolvedValueOnce(page([3, 4], true)).mockResolvedValueOnce(page([1, 2], false));

    await store().loadOlder("c1");
    expect(listMessages).toHaveBeenLastCalledWith("c1", { before: 5, limit: 50 });
    expect(stateOf().hasMoreBefore).toBe(true);
    await store().loadOlder("c1");
    expect(listMessages).toHaveBeenLastCalledWith("c1", { before: 3, limit: 50 });

    expect(seqs()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(stateOf().hasMoreBefore).toBe(false);
    listMessages.mockClear();
    await store().loadOlder("c1"); // 已经到最早一条：不再请求
    expect(listMessages).not.toHaveBeenCalled();
  });

  it("再次打开已加载的会话只补齐，不重新加载", async () => {
    await openWith12();
    listMessages.mockResolvedValueOnce(page([3]));
    await store().open("c1");
    expect(listMessages).toHaveBeenCalledTimes(1);
    expect(listMessages).toHaveBeenCalledWith("c1", { after: 2, limit: 100 });
    expect(seqs()).toEqual([1, 2, 3]);
  });
});

describe("收到消息：重复、正好接上、有缺口", () => {
  it("重复的丢弃，正好接在末尾的追加", async () => {
    await openWith12();
    store().receive(message(3));
    store().receive(message(3));
    store().receive(message(2));

    expect(seqs()).toEqual([1, 2, 3]);
    expect(listMessages).not.toHaveBeenCalled();
  });

  it("中间有缺口：按 after=末尾 seq 补齐，补齐完成前不显示后面的消息", async () => {
    await openWith12();
    listMessages.mockResolvedValueOnce(page([3, 4, 5]));

    store().receive(message(5));
    expect(seqs()).toEqual([1, 2]);
    await flush();

    expect(listMessages).toHaveBeenCalledWith("c1", { after: 2, limit: 100 });
    expect(seqs()).toEqual([1, 2, 3, 4, 5]);
  });

  it("补齐期间又发现缺口：结束后再补一次", async () => {
    await openWith12();
    let release!: (value: MessagePage) => void;
    listMessages.mockReturnValueOnce(new Promise(resolve => (release = resolve))).mockResolvedValueOnce(page([5, 6]));

    store().receive(message(4)); // 缺 3，开始补齐
    store().receive(message(6)); // 补齐请求还没返回，又发现缺口
    release(page([3, 4]));
    await flush();

    expect(listMessages).toHaveBeenNthCalledWith(2, "c1", { after: 4, limit: 100 });
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("补齐一页页拉取，直到没有更多", async () => {
    await openWith12();
    listMessages.mockResolvedValueOnce(page([3, 4], true)).mockResolvedValueOnce(page([5]));

    await store().catchUp("c1");

    expect(listMessages.mock.calls.map(call => call[1])).toEqual([
      { after: 2, limit: 100 },
      { after: 4, limit: 100 },
    ]);
    expect(seqs()).toEqual([1, 2, 3, 4, 5]);
  });

  it("没打开过的会话不保存消息", () => {
    store().receive(message(1));
    expect(stateOf().status).toBe("idle");
    expect(stateOf().messages).toEqual([]);
  });
});

describe("发送", () => {
  const sendMessage = vi.fn();
  beforeEach(() => {
    sendMessage.mockReset();
    useSocketStore.setState({ sendMessage });
  });

  it("同一会话逐条发送：上一条确认后才发下一条，确认的消息成为正式消息", async () => {
    await openWith12();
    const acks: ((m: Message) => void)[] = [];
    sendMessage.mockImplementation(() => new Promise(resolve => acks.push(resolve)));

    store().send("c1", "第一条");
    store().send("c1", "第二条");
    await flush();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(stateOf().pending.map(p => p.state)).toEqual(["sending", "sending"]);

    const first = sendMessage.mock.calls[0]![0];
    expect(first).toMatchObject({ conversationId: "c1", content: "第一条" });
    acks[0]!({ ...message(3, first.clientMessageId), content: "第一条" });
    await flush();

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1]![0]).toMatchObject({ content: "第二条" });
    expect(seqs()).toEqual([1, 2, 3]);
    expect(stateOf().pending.map(p => p.content)).toEqual(["第二条"]);
  });

  it("手机上没有 crypto 对象也能发送，每条的 clientMessageId 符合服务端格式且不重复", async () => {
    await openWith12();
    vi.stubGlobal("crypto", undefined);
    sendMessage.mockReturnValue(new Promise(() => {}));

    store().send("c1", "第一条");
    store().send("c1", "第二条");
    const ids = stateOf().pending.map(p => p.clientMessageId);
    vi.unstubAllGlobals();

    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("发送成功后更新会话列表的摘要（自己发的消息未读为 0）", async () => {
    await openWith12();
    useConversationsStore.setState({ conversations: [summary({ unreadCount: 0 })] });
    sendMessage.mockImplementation(async body => ({ ...message(3, body.clientMessageId), sender: { ...BOB, id: "me" } }));

    store().send("c1", "你好");
    await flush();

    expect(useConversationsStore.getState().conversations[0]).toMatchObject({ lastSeq: 3, unreadCount: 0 });
  });

  it("失败后保留在 pending 里显示原因；点重试用原 clientMessageId 重发，成功后只有一条", async () => {
    await openWith12();
    sendMessage.mockRejectedValueOnce(new ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, "服务暂不可用"));
    store().send("c1", "在吗");
    await flush();

    const failed = stateOf().pending[0]!;
    expect(failed).toMatchObject({ state: "failed", error: "服务暂不可用" });

    sendMessage.mockImplementationOnce(async body => message(3, body.clientMessageId));
    store().retry("c1", failed.clientMessageId);
    expect(stateOf().pending[0]).toMatchObject({ state: "sending", error: null });
    await flush();

    expect(sendMessage.mock.calls[1]![0].clientMessageId).toBe(failed.clientMessageId);
    expect(seqs()).toEqual([1, 2, 3]);
    expect(stateOf().pending).toEqual([]);
  });

  it("断网（不是服务端返回的错误）：显示“网络异常”，会话仍可发送", async () => {
    await openWith12();
    useConversationsStore.setState({ conversations: [summary()] });
    sendMessage.mockRejectedValueOnce(new api.NetworkError({ cause: new Error("未连接") }));

    store().send("c1", "断网了");
    await flush();

    expect(stateOf().pending[0]).toMatchObject({ state: "failed", error: "网络异常，消息未发送成功" });
    expect(useConversationsStore.getState().conversations[0]!.canSend).toBe(true);
  });

  it("403000：会话改为不能发送", async () => {
    await openWith12();
    useConversationsStore.setState({ conversations: [summary()] });
    sendMessage.mockRejectedValue(new ApiError(403, ErrorCode.FORBIDDEN, "你们已不是好友，不能发送消息"));

    store().send("c1", "在吗");
    await flush();

    expect(stateOf().pending[0]).toMatchObject({ state: "failed", error: "你们已不是好友，不能发送消息" });
    expect(useConversationsStore.getState().conversations[0]!.canSend).toBe(false);
  });

  it("删除失败的消息；发送中的不能删除", async () => {
    await openWith12();
    sendMessage.mockRejectedValueOnce(new Error("断网")).mockReturnValue(new Promise(() => {}));
    store().send("c1", "会失败");
    await flush();
    store().send("c1", "发送中");
    await flush();
    const [failed, sending] = stateOf().pending;

    store().discard("c1", sending!.clientMessageId);
    expect(stateOf().pending).toHaveLength(2);
    store().discard("c1", failed!.clientMessageId);
    expect(stateOf().pending.map(p => p.content)).toEqual(["发送中"]);
  });

  it("加载期间发出的消息，加载完成后出现在列表里时从 pending 去掉", async () => {
    let release!: (value: MessagePage) => void;
    listMessages.mockReturnValueOnce(new Promise(resolve => (release = resolve))).mockResolvedValueOnce(page([]));
    sendMessage.mockReturnValue(new Promise(() => {})); // 确认迟迟不到：只靠加载结果把 pending 去掉

    const opening = store().open("c1");
    store().send("c1", "hi");
    const clientMessageId = stateOf().pending[0]!.clientMessageId;
    release({ rows: [message(1), message(2), message(3, clientMessageId)], hasMore: false, nextCursor: null });
    await opening;

    expect(seqs()).toEqual([1, 2, 3]);
    expect(stateOf().pending).toEqual([]);
  });
});

describe("重新连上后", () => {
  it("当前打开的会话补齐，其他会话丢掉缓存，下次打开时重新加载", async () => {
    await openWith12();
    listMessages.mockResolvedValueOnce(page([5])).mockResolvedValueOnce(page([]));
    await store().open("c2");
    listMessages
      .mockReset()
      .mockResolvedValueOnce({ ...page([6]), rows: [message(6, "cm6", "c2")] })
      .mockResolvedValue(page([]));

    await store().catchUpAll("c2");

    expect(stateOf("c1").status).toBe("idle");
    expect(seqs("c2")).toEqual([5, 6]);
    expect(listMessages).toHaveBeenCalledWith("c2", { after: 5, limit: 100 });
  });

  it("有发送中消息的会话保留并补齐", async () => {
    await openWith12();
    useSocketStore.setState({ sendMessage: () => new Promise(() => {}) });
    store().send("c1", "还没发出去");
    listMessages.mockResolvedValueOnce(page([3]));

    await store().catchUpAll(null);

    expect(seqs()).toEqual([1, 2, 3]);
    expect(stateOf().pending).toHaveLength(1);
  });

  it("socket 每次连上（含回到前台）都对正在看的会话补齐", async () => {
    const { io } = await import("socket.io-client");
    const handlers = new Map<string, () => void>();
    vi.mocked(io).mockReturnValue({
      on: (event: string, handler: () => void) => handlers.set(event, handler),
      connect: vi.fn(),
      disconnect: vi.fn(),
      removeAllListeners: vi.fn(),
      sendBuffer: [],
    } as never);
    vi.mocked(api.listConversations).mockResolvedValue([]);
    await openWith12();
    store().setViewing("c1");
    listMessages.mockResolvedValueOnce(page([3, 4, 5, 6, 7]));

    useSocketStore.getState().connect();
    handlers.get("connect")!();
    await vi.waitFor(() => expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7]));
    useSocketStore.getState().disconnect();
  });
});

describe("被移出群聊与退出登录", () => {
  it("被移出：已加载的消息保留，不再翻页、补齐；重新被邀请后丢掉只读状态", async () => {
    listMessages.mockResolvedValueOnce(page([1, 2], true)).mockResolvedValueOnce(page([]));
    await store().open("c1");
    useConversationsStore.setState({ conversations: [summary({ type: "group" })] });
    listMessages.mockClear();

    useConversationsStore.getState().removed("c1");
    await store().loadOlder("c1");
    await store().catchUp("c1");
    await store().open("c1");

    expect(listMessages).not.toHaveBeenCalled();
    expect(seqs()).toEqual([1, 2]);
    expect(stateOf()).toMatchObject({ readOnly: true, hasMoreBefore: false });

    useConversationsStore.getState().added(summary({ type: "group" }));
    expect(stateOf().status).toBe("idle");
  });

  it("退出登录：清空所有会话的消息，在途请求的结果不写进新账号", async () => {
    let release!: (value: MessagePage) => void;
    listMessages.mockReturnValueOnce(new Promise(resolve => (release = resolve)));
    const opening = store().open("c1");

    resetAllStores();
    release(page([1, 2]));
    await opening;

    expect(stateOf().messages).toEqual([]);
    expect(store().byConversation).toEqual({});
  });
});

const photo = (name: string) => ({ kind: "image" as const, uri: `file:///cache/${name}`, name, mimeType: "image/jpeg", size: 1000, width: 400, height: 300 });

describe("图片与文件消息", () => {
  const sendMessage = vi.fn();
  const createUpload = vi.mocked(api.createUpload);
  const uploadToStorage = vi.mocked(api.uploadToStorage);
  const blob = { size: 1000 } as Blob;
  const pdf = { kind: "file" as const, uri: "file:///cache/a.pdf", name: "a.pdf", mimeType: "application/pdf", size: 1000, width: null, height: null };
  const form = { method: "PUT" as const, url: "https://storage.test/put", headers: { "Content-Type": "image/jpeg" } };

  beforeEach(() => {
    sendMessage.mockReset();
    createUpload.mockReset().mockImplementation(async input => ({ fileId: `f-${input.fileName}`, upload: form, expiresAt: "2026-01-01T00:00:00Z" }));
    uploadToStorage.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ blob: async () => blob })),
    );
    useSocketStore.setState({ sendMessage });
  });

  it("图片：createUpload（purpose、会话、文件名、类型、大小）→ 直传（地址、本地文件内容）→ 带 fileId、宽高发送，确认后成为正式消息", async () => {
    await openWith12();
    sendMessage.mockImplementation(async body => ({ ...message(3, body.clientMessageId), type: "image" }));

    store().sendAttachment("c1", photo("a.jpg"));
    await flush();

    expect(fetch).toHaveBeenCalledWith("file:///cache/a.jpg");
    expect(createUpload).toHaveBeenCalledWith({ purpose: "image", conversationId: "c1", fileName: "a.jpg", contentType: "image/jpeg", size: 1000 });
    expect(uploadToStorage).toHaveBeenCalledWith(form, blob, expect.any(Function));
    expect(sendMessage).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: expect.any(String), type: "image", fileId: "f-a.jpg", width: 400, height: 300 });
    expect(seqs()).toEqual([1, 2, 3]);
    expect(stateOf().pending).toEqual([]);
  });

  it("文件：purpose 为 file，发送 type 为 file、只带 fileId", async () => {
    await openWith12();
    sendMessage.mockImplementation(async body => ({ ...message(3, body.clientMessageId), type: "file" }));

    store().sendAttachment("c1", pdf);
    await flush();

    expect(createUpload).toHaveBeenCalledWith(expect.objectContaining({ purpose: "file", fileName: "a.pdf", contentType: "application/pdf" }));
    expect(sendMessage).toHaveBeenCalledWith({ conversationId: "c1", clientMessageId: expect.any(String), type: "file", fileId: "f-a.pdf" });
  });

  it("一次选 3 张图片：按选择顺序逐条发送成 3 条消息（上一条发完才上传、发送下一条）", async () => {
    await openWith12();
    const acks: ((m: Message) => void)[] = [];
    sendMessage.mockImplementation(() => new Promise(resolve => acks.push(resolve)));

    for (const name of ["1.jpg", "2.jpg", "3.jpg"]) store().sendAttachment("c1", photo(name));
    await flush();
    expect(createUpload).toHaveBeenCalledTimes(1);
    expect(stateOf().pending.map(p => p.attachment?.name)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);

    for (const [index, name] of ["1.jpg", "2.jpg", "3.jpg"].entries()) {
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(index + 1));
      expect(sendMessage.mock.calls[index]![0]).toMatchObject({ type: "image", fileId: `f-${name}` });
      acks[index]!({ ...message(3 + index, sendMessage.mock.calls[index]![0].clientMessageId), type: "image" });
      await flush();
    }
    expect(createUpload.mock.calls.map(call => call[0].fileName)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
    expect(seqs()).toEqual([1, 2, 3, 4, 5]);
    expect(stateOf().pending).toEqual([]);
  });

  it("上传过程中更新进度（只在百分比变化时），上传完成后记下 fileId", async () => {
    await openWith12();
    let report!: (loaded: number, total: number) => void;
    let finish!: () => void;
    uploadToStorage.mockImplementation((_form, _file, onProgress) => {
      report = onProgress!;
      return new Promise<void>(resolve => (finish = resolve));
    });
    sendMessage.mockReturnValue(new Promise(() => {}));

    store().sendAttachment("c1", photo("a.jpg"));
    await flush();
    expect(stateOf().pending[0]!.attachment).toMatchObject({ progress: 0, fileId: null });
    report(250, 1000);
    expect(stateOf().pending[0]!.attachment!.progress).toBe(25);
    report(1000, 1000);
    expect(stateOf().pending[0]!.attachment!.progress).toBe(100);
    finish();
    await flush();
    expect(stateOf().pending[0]!.attachment).toMatchObject({ fileId: "f-a.jpg" });
  });

  it("断网导致上传失败：显示失败；重试用原 clientMessageId 重新上传并发送，只有一条", async () => {
    await openWith12();
    uploadToStorage.mockRejectedValueOnce(new api.StorageUploadError(0, ""));

    store().sendAttachment("c1", photo("a.jpg"));
    await flush();
    const failed = stateOf().pending[0]!;
    expect(failed).toMatchObject({ state: "failed", error: "上传失败" });
    expect(sendMessage).not.toHaveBeenCalled();

    sendMessage.mockImplementationOnce(async body => ({ ...message(3, body.clientMessageId), type: "image" }));
    store().retry("c1", failed.clientMessageId);
    await flush();

    expect(createUpload).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[0]![0].clientMessageId).toBe(failed.clientMessageId);
    expect(seqs()).toEqual([1, 2, 3]);
    expect(stateOf().pending).toEqual([]);
  });

  it("服务端拒绝申请上传：显示服务端给的原因，可以删除", async () => {
    await openWith12();
    createUpload.mockRejectedValueOnce(new ApiError(422, ErrorCode.VALIDATION_FAILED, "文件过大"));

    store().sendAttachment("c1", pdf);
    await flush();
    expect(stateOf().pending[0]).toMatchObject({ state: "failed", error: "文件过大" });

    store().discard("c1", stateOf().pending[0]!.clientMessageId);
    expect(stateOf().pending).toEqual([]);
  });

  it("上传成功但发送失败：重试时不再上传，直接用已有的 fileId 发送", async () => {
    await openWith12();
    sendMessage.mockRejectedValueOnce(new api.NetworkError({ cause: new Error("未连接") }));

    store().sendAttachment("c1", pdf);
    await flush();
    const failed = stateOf().pending[0]!;
    expect(failed).toMatchObject({ state: "failed", error: "网络异常，消息未发送成功" });
    expect(failed.attachment!.fileId).toBe("f-a.pdf");

    sendMessage.mockImplementationOnce(async body => ({ ...message(3, body.clientMessageId), type: "file" }));
    store().retry("c1", failed.clientMessageId);
    await flush();

    expect(createUpload).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[1]![0]).toMatchObject({ type: "file", fileId: "f-a.pdf" });
    expect(stateOf().pending).toEqual([]);
  });

  it("409700（对象已不在）：清掉 fileId，重试时重新上传", async () => {
    await openWith12();
    sendMessage.mockRejectedValueOnce(new ApiError(409, ErrorCode.FILE_NOT_UPLOADED, "文件尚未上传"));

    store().sendAttachment("c1", pdf);
    await flush();
    const failed = stateOf().pending[0]!;
    expect(failed.attachment!.fileId).toBeNull();

    sendMessage.mockImplementationOnce(async body => ({ ...message(3, body.clientMessageId), type: "file" }));
    store().retry("c1", failed.clientMessageId);
    await flush();
    expect(createUpload).toHaveBeenCalledTimes(2);
  });
});

describe("@提及", () => {
  const sendMessage = vi.fn();
  beforeEach(() => {
    sendMessage.mockReset();
    useSocketStore.setState({ sendMessage });
  });

  it("带 mentions 发送：载荷里有被 @ 的成员 ID；没有 @ 时不带这个字段（与 P1 的载荷一致）", async () => {
    await openWith12();
    sendMessage.mockImplementation(async body => ({ ...message(3, body.clientMessageId), content: body.content }));

    store().send("c1", "@Bob 你好", ["u-bob"]);
    store().send("c1", "没有提及");
    await flush();

    expect(sendMessage.mock.calls[0]![0]).toEqual({ conversationId: "c1", clientMessageId: expect.any(String), content: "@Bob 你好", mentions: ["u-bob"] });
    expect(sendMessage.mock.calls[1]![0]).not.toHaveProperty("mentions");
  });

  it("发送失败后重试：仍带原来的 mentions", async () => {
    await openWith12();
    sendMessage.mockRejectedValueOnce(new Error("断线"));
    store().send("c1", "@Bob 你好", ["u-bob"]);
    await flush();
    const failed = stateOf().pending[0]!;
    expect(failed).toMatchObject({ state: "failed", mentions: ["u-bob"] });

    sendMessage.mockImplementationOnce(async body => ({ ...message(3, body.clientMessageId), content: "@Bob 你好" }));
    store().retry("c1", failed.clientMessageId);
    await flush();
    expect(sendMessage.mock.calls[1]![0]).toMatchObject({ mentions: ["u-bob"] });
  });

  it("图片、文件消息不带 mentions", async () => {
    await openWith12();
    sendMessage.mockImplementation(async body => ({ ...message(3, body.clientMessageId), type: "file" }));
    vi.mocked(api.createUpload).mockResolvedValue({ fileId: "f1", upload: {}, expiresAt: "2099-01-01T00:00:00Z" } as never);
    vi.mocked(api.uploadToStorage).mockResolvedValue(undefined);
    (globalThis as { fetch: unknown }).fetch = vi.fn(async () => ({ blob: async () => ({ size: 1 }) }));

    store().sendAttachment("c1", { kind: "file", uri: "file:///a.pdf", name: "a.pdf", mimeType: "application/pdf", size: 10, width: null, height: null });
    await flush();
    expect(sendMessage.mock.calls[0]![0]).not.toHaveProperty("mentions");
  });
});

const recalledOf = (seq: number, by = BOB): Message => ({ ...message(seq), content: "", file: null, mentions: [], recall: { by, at: "2026-01-01T01:00:00Z" } }) as Message;

describe("撤回", () => {
  it("applyRecall：已加载的同 id 消息整条替换，seq 与其他消息不变；没加载的会话、没加载到的消息不处理", async () => {
    await openWith12();
    store().applyRecall(recalledOf(2));
    expect(stateOf().messages.map(m => [m.seq, !!m.recall])).toEqual([
      [1, false],
      [2, true],
    ]);

    store().applyRecall({ ...recalledOf(9), id: "none" });
    store().applyRecall({ ...recalledOf(1), conversationId: "other" });
    expect(seqs()).toEqual([1, 2]);
    expect(store().byConversation.other).toBeUndefined();
  });

  it("recall：调用接口，成功后更新这条消息和会话摘要", async () => {
    await openWith12();
    vi.mocked(api.recallMessage).mockResolvedValue(recalledOf(2));
    const applyConversations = vi.spyOn(useConversationsStore.getState(), "applyRecall");

    await store().recall("c1", stateOf().messages[1]!);
    expect(api.recallMessage).toHaveBeenCalledWith("c1", "m2");
    expect(stateOf().messages[1]!.recall).not.toBeNull();
    expect(applyConversations).toHaveBeenCalledWith(expect.objectContaining({ id: "m2" }));
  });

  it("409000（已经撤回）：取回这条消息的最新状态，按成功处理", async () => {
    await openWith12();
    vi.mocked(api.recallMessage).mockRejectedValue(new ApiError(409, ErrorCode.CONFLICT, "消息已撤回"));
    listMessages.mockResolvedValueOnce({ rows: [recalledOf(2)], hasMore: false, nextCursor: null });

    await store().recall("c1", stateOf().messages[1]!);
    expect(listMessages).toHaveBeenCalledWith("c1", { after: 1, limit: 1 });
    expect(stateOf().messages[1]!.recall).not.toBeNull();
  });

  it("其他错误（超时、无权限、被禁言 403000 等）抛给调用方，消息不变", async () => {
    await openWith12();
    vi.mocked(api.recallMessage).mockRejectedValue(new ApiError(403, ErrorCode.FORBIDDEN, "超过 2 分钟，不能撤回"));

    await expect(store().recall("c1", stateOf().messages[1]!)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN, message: "超过 2 分钟，不能撤回" });
    expect(stateOf().messages[1]!.recall).toBeNull();
  });
});
