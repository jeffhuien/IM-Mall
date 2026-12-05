import { ApiError, ErrorCode, type Message, type MessagePage } from "@im-mall/api-client";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useConversationsStore } from "../src/stores/conversations";
import { useMessagesStore } from "../src/stores/messages";
import { useSocketStore } from "../src/stores/socket";

const { listMessages, createUpload, uploadToStorage, recallMessage } = vi.hoisted(() => ({ listMessages: vi.fn(), createUpload: vi.fn(), uploadToStorage: vi.fn(), recallMessage: vi.fn() }));

vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  listMessages,
  createUpload,
  uploadToStorage,
  recallMessage,
  listConversations: async () => [],
}));

const BOB = { id: "u-bob", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };

function message(seq: number, clientMessageId = "cm" + seq): Message {
  return {
    id: "m" + seq,
    conversationId: "c1",
    seq,
    sender: BOB,
    clientMessageId,
    type: "text",
    content: "消息 " + seq,
    file: null,
    createdAt: new Date(2026, 0, 1, 0, seq).toISOString(),
    recall: null,
    mentions: [],
  };
}

function page(seqs: number[], hasMore = false): MessagePage {
  return { rows: seqs.map(seq => message(seq)), hasMore, nextCursor: null };
}

const seqsOf = (store: ReturnType<typeof useMessagesStore>) => store.stateOf("c1").messages.map(m => m.seq);

/** 打开会话 c1：最新一页是 1、2，随后的补齐没有新消息。 */
async function openWith12() {
  const store = useMessagesStore();
  listMessages.mockResolvedValueOnce(page([1, 2])).mockResolvedValueOnce(page([]));
  await store.open("c1");
  listMessages.mockClear();
  return store;
}

afterEach(() => {
  listMessages.mockReset();
  createUpload.mockReset();
  uploadToStorage.mockReset();
  recallMessage.mockReset();
});

describe("收到消息", () => {
  it("seq 正好接在末尾就追加；重复的忽略", async () => {
    const store = await openWith12();

    store.receive(message(3));
    store.receive(message(3));
    store.receive(message(2));

    expect(seqsOf(store)).toEqual([1, 2, 3]);
    expect(listMessages).not.toHaveBeenCalled();
  });

  it("中间有缺口：按 after=末尾 seq 补齐，不会先显示后面的消息", async () => {
    const store = await openWith12();
    listMessages.mockResolvedValueOnce(page([3, 4, 5]));

    store.receive(message(5));
    expect(seqsOf(store)).toEqual([1, 2]);
    await flushPromises();

    expect(listMessages).toHaveBeenCalledWith("c1", { after: 2, limit: 100 });
    expect(seqsOf(store)).toEqual([1, 2, 3, 4, 5]);
  });

  it("补齐期间又发现缺口：结束后再补一次", async () => {
    const store = await openWith12();
    let release!: (value: MessagePage) => void;
    listMessages.mockReturnValueOnce(new Promise(resolve => (release = resolve))).mockResolvedValueOnce(page([5, 6]));

    store.receive(message(4)); // 缺 3，开始补齐
    store.receive(message(6)); // 补齐请求还没返回，又发现缺口
    release(page([3, 4]));
    await flushPromises();

    expect(listMessages).toHaveBeenNthCalledWith(2, "c1", { after: 4, limit: 100 });
    expect(seqsOf(store)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("补齐一页页拉取，直到没有更多", async () => {
    const store = await openWith12();
    listMessages.mockResolvedValueOnce(page([3, 4], true)).mockResolvedValueOnce(page([5]));

    await store.catchUp("c1");

    expect(listMessages.mock.calls.map(call => call[1])).toEqual([
      { after: 2, limit: 100 },
      { after: 4, limit: 100 },
    ]);
    expect(seqsOf(store)).toEqual([1, 2, 3, 4, 5]);
  });

  it("没打开过的会话不保存消息", () => {
    const store = useMessagesStore();
    store.receive(message(1));
    expect(store.stateOf("c1").status).toBe("idle");
    expect(store.stateOf("c1").messages).toEqual([]);
  });
});

describe("发送", () => {
  it("同一会话逐条发送：上一条确认后才发下一条", async () => {
    const store = await openWith12();
    const acks: ((m: Message) => void)[] = [];
    const send = vi.spyOn(useSocketStore(), "sendMessage").mockImplementation(() => new Promise(resolve => acks.push(resolve)));

    store.send("c1", "第一条");
    store.send("c1", "第二条");
    await flushPromises();
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.stateOf("c1").pending.map(p => p.state)).toEqual(["sending", "sending"]);

    const first = send.mock.calls[0]![0];
    acks[0]!({ ...message(3, first.clientMessageId), content: "第一条" });
    await flushPromises();

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toMatchObject({ content: "第二条" });
    // 确认的那条成为正式消息，pending 只剩第二条
    expect(seqsOf(store)).toEqual([1, 2, 3]);
    expect(store.stateOf("c1").pending.map(p => p.content)).toEqual(["第二条"]);
  });

  it("失败后保留在 pending 里显示原因；403000 时会话改为不能发送", async () => {
    const store = await openWith12();
    const conversations = useConversationsStore();
    conversations.conversations = [
      {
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
      },
    ];
    vi.spyOn(useSocketStore(), "sendMessage").mockRejectedValue(new ApiError(403, ErrorCode.FORBIDDEN, "你们已不是好友，不能发送消息"));

    store.send("c1", "在吗");
    await flushPromises();

    expect(store.stateOf("c1").pending[0]).toMatchObject({ state: "failed", error: "你们已不是好友，不能发送消息" });
    expect(conversations.conversations[0]!.canSend).toBe(false);
  });

  it("加载期间发出的消息，加载完成后出现在列表里时从 pending 去掉", async () => {
    const store = useMessagesStore();
    let release!: (value: MessagePage) => void;
    listMessages.mockReturnValueOnce(new Promise(resolve => (release = resolve))).mockResolvedValueOnce(page([]));
    // 确认迟迟不到：只靠加载结果把 pending 去掉
    vi.spyOn(useSocketStore(), "sendMessage").mockReturnValue(new Promise(() => {}));

    const opening = store.open("c1");
    store.send("c1", "hi");
    const clientMessageId = store.stateOf("c1").pending[0]!.clientMessageId;
    // 服务端已经写入这条消息：最新一页里包含它
    release({ rows: [message(1), message(2), message(3, clientMessageId)], hasMore: false, nextCursor: null });
    await opening;

    expect(seqsOf(store)).toEqual([1, 2, 3]);
    expect(store.stateOf("c1").pending).toEqual([]);
  });
});

const ticket = (fileId: string) => ({
  fileId,
  upload: { method: "PUT" as const, url: "https://storage.test/im-mall-files/tmp/" + fileId, headers: { "Content-Type": "image/png" } },
  expiresAt: "2026-01-01T00:10:00.000000Z",
});
const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "a.png", { type: "image/png" });

describe("发送图片、文件", () => {
  it("先申请上传、直传 MinIO，再发送引用 fileId 的消息", async () => {
    globalThis.URL.createObjectURL = vi.fn(() => "blob:preview");
    globalThis.URL.revokeObjectURL = vi.fn();
    const store = await openWith12();
    createUpload.mockResolvedValue(ticket("f-1"));
    uploadToStorage.mockImplementation(async (_form, _file, onProgress?: (loaded: number, total: number) => void) => onProgress?.(2, 4));
    const send = vi.spyOn(useSocketStore(), "sendMessage").mockImplementation(async body => ({ ...message(3, body.clientMessageId), type: "image", content: "" }));

    store.sendAttachment("c1", { kind: "image", file: png(), width: 640, height: 480 });
    expect(store.stateOf("c1").pending[0]!.attachment).toMatchObject({ kind: "image", previewUrl: "blob:preview", progress: 0 });
    await flushPromises();

    expect(createUpload).toHaveBeenCalledWith({ purpose: "image", conversationId: "c1", fileName: "a.png", contentType: "image/png", size: 4 });
    expect(send.mock.calls[0]![0]).toMatchObject({ conversationId: "c1", type: "image", fileId: "f-1", width: 640, height: 480 });
    expect(seqsOf(store)).toEqual([1, 2, 3]);
    expect(store.stateOf("c1").pending).toEqual([]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("发送失败后重试不再上传；409700 时重试会重新上传", async () => {
    const store = await openWith12();
    createUpload.mockResolvedValueOnce(ticket("f-1")).mockResolvedValueOnce(ticket("f-2"));
    uploadToStorage.mockResolvedValue(undefined);
    const send = vi
      .spyOn(useSocketStore(), "sendMessage")
      .mockRejectedValueOnce(new ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, "文件存储暂不可用"))
      .mockRejectedValueOnce(new ApiError(409, ErrorCode.FILE_NOT_UPLOADED, "文件未上传完成或内容不符，请重新上传"))
      .mockImplementation(async body => ({ ...message(3, body.clientMessageId), type: "file", content: "" }));
    const doc = new File(["hello"], "说明.txt", { type: "text/plain" });

    store.sendAttachment("c1", { kind: "file", file: doc });
    await flushPromises();
    const item = store.stateOf("c1").pending[0]!;
    expect(item.state).toBe("failed");
    expect(item.error).toBe("文件存储暂不可用");

    store.retry("c1", item.clientMessageId);
    await flushPromises();
    expect(createUpload).toHaveBeenCalledTimes(1); // 已上传过，直接重发
    expect(send.mock.calls[1]![0]).toMatchObject({ type: "file", fileId: "f-1" });
    expect(store.stateOf("c1").pending[0]!.state).toBe("failed");

    store.retry("c1", item.clientMessageId);
    await flushPromises();
    expect(createUpload).toHaveBeenCalledTimes(2); // 对象不在了，重新上传
    expect(send.mock.calls[2]![0]).toMatchObject({ type: "file", fileId: "f-2" });
    expect(store.stateOf("c1").pending).toEqual([]);
  });

  it("上传被拒绝时显示失败，不发送消息", async () => {
    const store = await openWith12();
    createUpload.mockRejectedValue(new ApiError(422, ErrorCode.VALIDATION_FAILED, "请求参数不正确"));
    const send = vi.spyOn(useSocketStore(), "sendMessage");

    store.sendAttachment("c1", { kind: "file", file: new File(["x"], "x.bin") });
    await flushPromises();

    expect(send).not.toHaveBeenCalled();
    expect(store.stateOf("c1").pending[0]).toMatchObject({ state: "failed", error: "请求参数不正确" });
  });
});

describe("撤回（docs/design/P2-04）", () => {
  const ALICE = { id: "u-alice", username: "alice", displayName: "Alice", avatarUrl: null, isBot: false };
  const recalled = (seq: number): Message => ({ ...message(seq), content: "", recall: { by: ALICE, at: new Date(2026, 0, 1, 1).toISOString() } });

  it("message.recalled：已加载的同 id 消息整条替换；没加载到的不处理", async () => {
    const store = await openWith12();
    store.applyRecall(recalled(2));
    expect(store.stateOf("c1").messages[1]).toMatchObject({ seq: 2, content: "", recall: { by: { id: "u-alice" } } });
    store.applyRecall({ ...recalled(9), conversationId: "c9" });
    expect(store.stateOf("c9").messages).toEqual([]);
  });

  it("撤回成功：替换本地消息并更新会话摘要；409000 时取回最新状态", async () => {
    const store = await openWith12();
    const conversations = useConversationsStore();
    const summaryRecall = vi.spyOn(conversations, "applyRecall");
    recallMessage.mockResolvedValueOnce(recalled(1));
    await store.recall("c1", message(1));
    expect(store.stateOf("c1").messages[0]!.recall).not.toBeNull();
    expect(summaryRecall).toHaveBeenCalledWith(recalled(1));

    recallMessage.mockRejectedValueOnce(new ApiError(409, ErrorCode.CONFLICT, "消息已撤回"));
    listMessages.mockReset().mockResolvedValueOnce({ rows: [recalled(2)], hasMore: true, nextCursor: "2" });
    await store.recall("c1", message(2));
    expect(listMessages).toHaveBeenCalledWith("c1", { after: 1, limit: 1 });
    expect(store.stateOf("c1").messages[1]!.recall).not.toBeNull();

    recallMessage.mockRejectedValueOnce(new ApiError(403, ErrorCode.FORBIDDEN, "只能撤回 2 分钟内发送的消息"));
    await expect(store.recall("c1", message(1))).rejects.toThrow("只能撤回 2 分钟内发送的消息");
  });

  it("重连后：当前打开的会话补齐，其他会话丢掉缓存，下次打开时重新加载", async () => {
    const store = await openWith12();
    listMessages.mockResolvedValueOnce(page([5])).mockResolvedValueOnce(page([]));
    await store.open("c2");
    listMessages.mockReset().mockResolvedValue(page([]));

    await store.catchUpAll("c2");
    expect(store.stateOf("c1").status).toBe("idle");
    expect(store.stateOf("c2").messages.map(m => m.seq)).toEqual([5]);
    expect(listMessages).toHaveBeenCalledWith("c2", { after: 5, limit: 100 });
  });
});
